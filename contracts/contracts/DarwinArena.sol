// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint32, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ArenaPriceOracle} from "./ArenaPriceOracle.sol";

/// @title DarwinArena
/// @notice 1v1 confidential crypto-basket duels on the Zama Protocol.
///
/// Players stake confidential cUSDC on a table, draft an *encrypted* basket of 2 to 6 assets
/// (weights in 5 % steps summing to 100 %), then watch a 5 minute duel scored on public oracle
/// prices. Three mutations (DOUBLE / FREEZE / SWAP) are drawn with the FHEVM encrypted PRNG when
/// the match is filled and stay hidden until they fire. Each player may rebalance twice.
///
/// Confidentiality model (see README):
///  - weights are `euint32`, decryptable by their owner only, never by the rival;
///  - scores accumulate homomorphically as `pos` / `neg` unsigned accumulators;
///  - the winner is chosen with an encrypted comparison and the pot is paid with encrypted
///    amounts in the same transaction (no decryption needed to move money);
///  - only mutations (once due), a coarse "who leads" beacon at each mutation, and the final
///    outcome and scores are ever publicly decrypted, always verified with KMS proofs.
contract DarwinArena is ZamaEthereumConfig, Ownable2Step, IERC7984Receiver {
    // ---------------------------------------------------------------- constants

    uint256 public constant ASSET_COUNT = 6;
    /// @notice Weights are expressed in units of 5 %: a full basket is 20 units.
    uint32 public constant FULL_BASKET_UNITS = 20;
    uint32 public constant MIN_LEGS = 2;
    uint32 public constant MAX_LEGS = 6;
    uint8 public constant MAX_REBALANCES = 2;
    uint8 public constant MUTATION_COUNT = 3;
    uint8 public constant MAX_MULTIPLIER = 4;
    /// @notice Returns are measured in parts per million and clamped to +/-20 % per segment,
    ///         which bounds every accumulator well below 2^31.
    int256 public constant RETURN_SCALE = 1e6;
    int256 public constant MAX_SEGMENT_RETURN = 200_000;
    /// @notice Offset added to revealed final scores so they fit an unsigned integer.
    uint32 public constant SCORE_OFFSET = 2 ** 31;
    /// @notice score (in %) = (revealedScore - SCORE_OFFSET) / SCORE_PERCENT_DIVISOR
    uint256 public constant SCORE_PERCENT_DIVISOR = 200_000;
    uint16 public constant PAYOUT_BPS = 9_500;
    uint32 public constant WIN_POINTS = 20;
    uint32 public constant LOSS_POINTS = 16;
    uint8 public constant NO_ASSET = type(uint8).max;
    /// @notice A start price older than this before the green light is not a start price: the
    ///         race then counts from the first round pushed after it (no idle-oracle moves).
    uint64 public constant START_MAX_AGE = 30;

    // ---------------------------------------------------------------- types

    enum Status {
        None,
        Open, // waiting for an opponent
        Drafting, // both seated, encrypted baskets being submitted
        Live, // duel running
        Settled, // pot paid with encrypted amounts, outcome awaiting public decryption
        Finalized, // outcome verified on-chain, ranks updated
        Cancelled // open match withdrawn before an opponent joined
    }

    enum MutationKind {
        Double, // an asset's weight is doubled for both players
        Freeze, // an asset's price is frozen for `freezeSeconds`
        Swap // players exchange their weights in an asset
    }

    /// @notice Outcome codes, as publicly decrypted at finalisation.
    uint8 public constant OUTCOME_DRAW = 0;
    uint8 public constant OUTCOME_A_WINS = 1;
    uint8 public constant OUTCOME_B_WINS = 2;
    uint8 public constant OUTCOME_VOID = 3;

    struct Timing {
        uint32 draftSeconds;
        uint32 duelSeconds;
        uint32 freezeSeconds;
        uint32 settleGrace;
        uint32[3] mutationOffsets;
        /// @dev Starting grid: the duel clock starts this long after the second basket is locked.
        ///      The three mutations are made publicly decryptable at the lock, and the KMS needs
        ///      about half a minute, so the grid lets them be known (telegraphed to both players at
        ///      the same moment) before the first one is due.
        uint32 gridSeconds;
    }

    /// @notice Public part of a match.
    struct Match {
        address[2] players;
        uint8 table;
        Status status;
        bool forfeit;
        bool[2] submitted;
        uint8[2] rebalances;
        uint8 mutationsRevealed;
        uint8 mutationsApplied;
        uint8 frozenAsset;
        uint8 outcome;
        uint8[3] mutationKinds; // valid once applied
        uint8[3] mutationAssets; // valid once applied
        uint8[6] multipliers;
        uint64 createdAt;
        uint64 draftDeadline;
        uint64 startAt;
        uint64 endAt;
        uint64 frozenUntil;
        uint256 startRoundId;
        uint256 lastRoundId;
        uint32[2] finalScores; // offset by SCORE_OFFSET, valid once finalized
        /// @dev Each player's delegate for this match (a key in their browser, 0 if none): it may
        ///      submit the basket, rebalance, leave an open table and decrypt the player's values,
        ///      so the stake is the only transaction the player signs.
        address[2] sessions;
    }

    /// @notice Encrypted part of a match. Handles are public, plaintexts are ACL-protected.
    struct Sealed {
        euint32[6][2] weights;
        ebool[2] valid;
        euint64[2] paid;
        ebool[2] funded;
        euint32[2] pos;
        euint32[2] neg;
        euint16[3] mutationKinds;
        euint16[3] mutationAssets;
        euint8 lead;
        euint8 outcome;
        euint32[2] finalScores;
    }

    struct Profile {
        string name;
        uint32 points;
        uint32 wins;
        uint32 losses;
        uint32 draws;
        uint32 streak;
        uint32 bestStreak;
        uint32 mutationsSurvived;
        uint32 rebalancesUsed;
        int64 totalScore; // sum of signed raw scores (see SCORE_PERCENT_DIVISOR)
        int64 bestScore;
        uint32 played;
    }

    // ---------------------------------------------------------------- storage

    IERC7984 public immutable token;
    ArenaPriceOracle public immutable oracle;
    address public treasury;
    /// @notice Contract allowed to read the winner's encrypted weights to mint their basket.
    address public basketMinter;

    uint32 public immutable draftSeconds;
    uint32 public immutable duelSeconds;
    uint32 public immutable freezeSeconds;
    uint32 public immutable settleGrace;
    uint32 public immutable gridSeconds;
    uint32 private immutable _offset0;
    uint32 private immutable _offset1;
    uint32 private immutable _offset2;

    uint64[3] private _tableStakes;

    uint256 public matchCount;
    mapping(uint256 id => Match) private _matches;
    mapping(uint256 id => Sealed) internal _sealed;
    mapping(uint8 table => uint256 id) public openMatchOfTable;
    mapping(address player => Profile) private _profiles;
    mapping(address player => uint256[]) private _history;

    // ---------------------------------------------------------------- errors / events

    error InvalidTable(uint8 table);
    error InvalidTiming();
    error AlreadyWaiting(uint256 id);
    error WrongStatus(uint256 id, Status status);
    error NotPlayer(uint256 id, address account);
    error AlreadySubmitted(uint256 id);
    error DraftClosed(uint256 id);
    error DraftStillOpen(uint256 id);
    error DuelOver(uint256 id);
    error DuelNotOver(uint256 id);
    error NoRebalanceLeft(uint256 id);
    error MutationPending(uint256 id, uint8 index);
    error MutationNotDue(uint256 id, uint8 index);
    error NothingToReveal(uint256 id);
    error NothingToApply(uint256 id);
    error MutationsPending(uint256 id);
    error DuelNotStarted(uint256 id);
    error NameTooLong();
    error NotStakeToken(address caller);

    event MatchCreated(uint256 indexed id, uint8 indexed table, address indexed playerA);
    event MatchJoined(uint256 indexed id, address indexed playerB, uint64 draftDeadline);
    event MatchCancelled(uint256 indexed id);
    event BasketSubmitted(uint256 indexed id, address indexed player);
    event DuelStarted(uint256 indexed id, uint64 startAt, uint64 endAt, uint256 startRoundId);
    event Rebalanced(uint256 indexed id, address indexed player, uint8 used);
    event Checkpoint(uint256 indexed id, uint256 roundId);
    event MutationRevealed(uint256 indexed id, uint8 indexed index, bytes32 kindHandle, bytes32 assetHandle);
    event MutationApplied(uint256 indexed id, uint8 indexed index, uint8 kind, uint8 asset, uint64 at);
    event LeadBeacon(uint256 indexed id, uint8 indexed index, bytes32 leadHandle);
    event MatchSettled(uint256 indexed id, bool forfeit, bytes32 outcomeHandle);
    event MatchFinalized(uint256 indexed id, uint8 outcome, uint32 scoreA, uint32 scoreB);
    event NameSet(address indexed player, string name);
    event TreasurySet(address treasury);
    event BasketMinterSet(address minter);

    // ---------------------------------------------------------------- construction

    constructor(
        address owner_,
        IERC7984 token_,
        ArenaPriceOracle oracle_,
        address treasury_,
        uint64[3] memory tableStakes_,
        Timing memory timing_
    ) Ownable(owner_) {
        uint32[3] memory o = timing_.mutationOffsets;
        if (
            timing_.draftSeconds == 0 ||
            timing_.freezeSeconds == 0 ||
            o[0] == 0 ||
            o[0] >= o[1] ||
            o[1] >= o[2] ||
            o[2] >= timing_.duelSeconds ||
            o[0] + timing_.freezeSeconds > o[1] ||
            o[1] + timing_.freezeSeconds > o[2]
        ) revert InvalidTiming();
        token = token_;
        oracle = oracle_;
        treasury = treasury_;
        _tableStakes = tableStakes_;
        draftSeconds = timing_.draftSeconds;
        duelSeconds = timing_.duelSeconds;
        freezeSeconds = timing_.freezeSeconds;
        settleGrace = timing_.settleGrace;
        gridSeconds = timing_.gridSeconds;
        _offset0 = o[0];
        _offset1 = o[1];
        _offset2 = o[2];
    }

    // ---------------------------------------------------------------- admin

    function setTreasury(address treasury_) external onlyOwner {
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setBasketMinter(address minter) external onlyOwner {
        basketMinter = minter;
        emit BasketMinterSet(minter);
    }

    // ---------------------------------------------------------------- profile

    function setName(string calldata name_) external {
        if (bytes(name_).length > 24) revert NameTooLong();
        _profiles[msg.sender].name = name_;
        emit NameSet(msg.sender, name_);
    }

    // ---------------------------------------------------------------- lobby

    /// @notice Seats the caller at a table: joins the waiting match if there is one, otherwise
    ///         opens a new match. The stake is pulled as an encrypted ERC-7984 transfer, so the
    ///         caller must have set this contract as operator on the token.
    /// @dev ERC-7984 transfers move 0 instead of reverting on insufficient balance. The amount
    ///      actually moved is kept encrypted; an unfunded seat voids the match at settlement.
    function joinTable(uint8 table) external returns (uint256 id) {
        uint64 stake = _stakeOf(table);
        euint64 amount = FHE.asEuint64(stake);
        FHE.allowTransient(amount, address(token));
        euint64 paid = token.confidentialTransferFrom(msg.sender, address(this), amount);
        (id, ) = _seat(msg.sender, table, address(0), paid);
    }

    /// @notice One-transaction entry: the player calls `token.confidentialTransferAndCall(arena,
    ///         encryptedStake, proof, abi.encode(table, session))`. No operator approval, and the
    ///         `session` key becomes the player's delegate for the match. A transfer that is not
    ///         exactly the stake is refunded by the token and leaves the seat unfunded.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata data
    ) external returns (ebool) {
        if (msg.sender != address(token)) revert NotStakeToken(msg.sender);
        (uint8 table, address session) = abi.decode(data, (uint8, address));
        (, ebool funded) = _seat(from, table, session, amount);
        FHE.allowTransient(funded, msg.sender);
        return funded;
    }

    function _stakeOf(uint8 table) private view returns (uint64) {
        if (table >= 3) revert InvalidTable(table);
        return _tableStakes[table];
    }

    function _seat(address player, uint8 table, address session, euint64 paid) private returns (uint256 id, ebool funded) {
        uint64 stake = _stakeOf(table);
        funded = FHE.eq(paid, stake);
        uint256 waiting = openMatchOfTable[table];
        uint8 side;
        if (waiting != 0) {
            Match storage w = _matches[waiting];
            if (w.players[0] == player) revert AlreadyWaiting(waiting);
            id = waiting;
            side = 1;
            openMatchOfTable[table] = 0;
            w.players[1] = player;
            w.sessions[1] = session;
            w.status = Status.Drafting;
            w.draftDeadline = uint64(block.timestamp) + draftSeconds;
            _drawMutations(id);
            emit MatchJoined(id, player, w.draftDeadline);
        } else {
            id = ++matchCount;
            Match storage m = _matches[id];
            m.players[0] = player;
            m.sessions[0] = session;
            m.table = table;
            m.status = Status.Open;
            m.createdAt = uint64(block.timestamp);
            m.frozenAsset = NO_ASSET;
            openMatchOfTable[table] = id;
            emit MatchCreated(id, table, player);
        }
        // a transfer that is not exactly the stake is refunded by the token (callback path) or
        // was short (operator path): either way nothing of it counts as paid
        Sealed storage s = _sealed[id];
        euint64 kept = FHE.select(funded, paid, FHE.asEuint64(0));
        s.paid[side] = kept;
        s.funded[side] = funded;
        FHE.allowThis(kept);
        FHE.allowThis(funded);
        _history[player].push(id);
    }

    /// @notice Withdraws an open match nobody joined yet and refunds the encrypted stake.
    function cancel(uint256 id) external {
        Match storage m = _matches[id];
        if (m.status != Status.Open) revert WrongStatus(id, m.status);
        if (m.players[0] != msg.sender && (m.sessions[0] == address(0) || m.sessions[0] != msg.sender)) revert NotPlayer(id, msg.sender);
        m.status = Status.Cancelled;
        openMatchOfTable[m.table] = 0;
        euint64 refund = _sealed[id].paid[0];
        FHE.allowTransient(refund, address(token));
        token.confidentialTransfer(m.players[0], refund);
        emit MatchCancelled(id);
    }

    // ---------------------------------------------------------------- draft

    /// @notice Submits an encrypted basket: six weights (cWETH, cWBTC, cZAMA, cXAUt, cPENDLE, ctGBP) in units
    ///         of 5 %. Validity is checked homomorphically and kept secret: an invalid basket is
    ///         stored as such and loses at settlement, without anyone learning it during the duel.
    function submitBasket(uint256 id, externalEuint8[6] calldata weights, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.status != Status.Drafting) revert WrongStatus(id, m.status);
        if (block.timestamp > m.draftDeadline) revert DraftClosed(id);
        uint8 side = _sideOf(m, id, msg.sender);
        if (m.submitted[side]) revert AlreadySubmitted(id);

        Sealed storage s = _sealed[id];
        euint32[6] memory w = _readWeights(weights, proof);
        ebool valid = _validate(w);
        for (uint256 i; i < ASSET_COUNT; ++i) {
            _storeWeight(s, m, side, i, w[i]);
        }
        s.valid[side] = valid;
        FHE.allowThis(valid);
        _allowSide(valid, m, side); // the owner may check their own draft, nobody else

        m.submitted[side] = true;
        emit BasketSubmitted(id, m.players[side]);

        if (m.submitted[0] && m.submitted[1]) _startDuel(id);
    }

    /// @notice If the draft window closed with a missing basket, the absent player forfeits.
    ///         Nobody submitted: the match is a draw and both stakes are refunded.
    function claimDraftTimeout(uint256 id) external {
        Match storage m = _matches[id];
        if (m.status != Status.Drafting) revert WrongStatus(id, m.status);
        if (block.timestamp <= m.draftDeadline) revert DraftStillOpen(id);
        Sealed storage s = _sealed[id];
        for (uint8 side; side < 2; ++side) {
            s.pos[side] = FHE.asEuint32(0);
            s.neg[side] = FHE.asEuint32(0);
        }
        m.forfeit = true;
        m.status = Status.Settled;
        ebool winA = FHE.asEbool(m.submitted[0] && !m.submitted[1]);
        ebool winB = FHE.asEbool(m.submitted[1] && !m.submitted[0]);
        _settleFunds(id, winA, winB);
    }

    // ---------------------------------------------------------------- duel

    /// @notice Spends one of the two rebalances on a fresh encrypted basket. The weight of an
    ///         asset frozen right now cannot change. An invalid basket keeps the previous one.
    function rebalance(uint256 id, externalEuint8[6] calldata weights, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.status != Status.Live) revert WrongStatus(id, m.status);
        if (block.timestamp >= m.endAt) revert DuelOver(id);
        if (block.timestamp < m.startAt) revert DuelNotStarted(id);
        uint8 side = _sideOf(m, id, msg.sender);
        if (m.rebalances[side] >= MAX_REBALANCES) revert NoRebalanceLeft(id);
        // A due mutation may still be waiting for its KMS proof: the rebalance checkpoints to now
        // anyway, so that mutation counts from this checkpoint instead of its scheduled time. The
        // shift is the same for both players and lasts at most a block or two.
        _checkpoint(id, oracle.latestRoundId());

        Sealed storage s = _sealed[id];
        euint32[6] memory w = _readWeights(weights, proof);
        bool frozenNow = m.frozenAsset != NO_ASSET && block.timestamp < m.frozenUntil;
        if (frozenNow) w[m.frozenAsset] = s.weights[side][m.frozenAsset];
        ebool valid = _validate(w);
        for (uint256 i; i < ASSET_COUNT; ++i) {
            _storeWeight(s, m, side, i, FHE.select(valid, w[i], s.weights[side][i]));
        }
        m.rebalances[side] += 1;
        emit Rebalanced(id, m.players[side], m.rebalances[side]);
    }

    /// @notice Applies a revealed mutation, given its public decryption and the KMS proof.
    ///         The score is checkpointed at the mutation's scheduled time first (or stays at a later
    ///         rebalance checkpoint).
    function applyMutation(uint256 id, uint16 kind, uint16 asset, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.status != Status.Live) revert WrongStatus(id, m.status);
        uint8 k = m.mutationsApplied;
        if (k >= m.mutationsRevealed) revert NothingToApply(id);
        Sealed storage s = _sealed[id];

        bytes32[] memory handles = new bytes32[](2);
        handles[0] = FHE.toBytes32(s.mutationKinds[k]);
        handles[1] = FHE.toBytes32(s.mutationAssets[k]);
        FHE.checkSignatures(handles, abi.encode(kind, asset), proof);

        uint64 at = m.startAt + mutationOffset(k);
        if (block.timestamp < at) revert MutationNotDue(id, k);
        _checkpoint(id, oracle.roundAtOrBefore(at));

        uint8 a = uint8(asset);
        if (kind == uint16(MutationKind.Double)) {
            if (m.multipliers[a] < MAX_MULTIPLIER) m.multipliers[a] *= 2;
        } else if (kind == uint16(MutationKind.Freeze)) {
            m.frozenAsset = a;
            m.frozenUntil = at + freezeSeconds;
        } else {
            // Swap: exchange the encrypted weight handles. Each player can now decrypt the weight
            // they received, i.e. the rival's former weight in this asset (designed reveal).
            euint32 wa = s.weights[0][a];
            euint32 wb = s.weights[1][a];
            _storeWeight(s, m, 0, a, wb);
            _storeWeight(s, m, 1, a, wa);
        }
        m.mutationKinds[k] = uint8(kind);
        m.mutationAssets[k] = a;
        m.mutationsApplied = k + 1;
        emit MutationApplied(id, k, uint8(kind), a, at);

        // Coarse public beacon: who leads after this mutation (0 tie, 1 A, 2 B).
        (ebool aAhead, ebool bAhead) = _compare(s);
        euint8 lead = FHE.select(aAhead, FHE.asEuint8(1), FHE.select(bAhead, FHE.asEuint8(2), FHE.asEuint8(0)));
        FHE.allowThis(lead);
        FHE.makePubliclyDecryptable(lead);
        s.lead = lead;
        emit LeadBeacon(id, k, FHE.toBytes32(lead));
    }

    /// @notice Ends a duel: final checkpoint at the last oracle round before the end, encrypted
    ///         winner selection and encrypted payouts. Anyone can call it once the duel is over
    ///         and every mutation has been applied (or the grace period expired).
    function settle(uint256 id) external {
        Match storage m = _matches[id];
        if (m.status != Status.Live) revert WrongStatus(id, m.status);
        if (block.timestamp < m.endAt) revert DuelNotOver(id);
        if (m.mutationsApplied < MUTATION_COUNT && block.timestamp < m.endAt + settleGrace) {
            revert MutationsPending(id);
        }
        _checkpoint(id, oracle.roundAtOrBefore(m.endAt));
        m.status = Status.Settled;

        Sealed storage s = _sealed[id];
        (ebool aAhead, ebool bAhead) = _compare(s);
        // An invalid draft loses against a valid one; two invalid drafts draw.
        ebool winA = FHE.and(s.valid[0], FHE.or(FHE.not(s.valid[1]), aAhead));
        ebool winB = FHE.and(s.valid[1], FHE.or(FHE.not(s.valid[0]), bAhead));
        _settleFunds(id, winA, winB);
    }

    /// @notice Publishes the decrypted outcome and final scores, verified against the KMS proof,
    ///         and updates both players' ranks, stats and history. Anyone can call it.
    function finalize(uint256 id, uint8 outcome, uint32 scoreA, uint32 scoreB, bytes calldata proof) external {
        Match storage m = _matches[id];
        if (m.status != Status.Settled) revert WrongStatus(id, m.status);
        Sealed storage s = _sealed[id];
        bytes32[] memory handles = new bytes32[](3);
        handles[0] = FHE.toBytes32(s.outcome);
        handles[1] = FHE.toBytes32(s.finalScores[0]);
        handles[2] = FHE.toBytes32(s.finalScores[1]);
        FHE.checkSignatures(handles, abi.encode(outcome, scoreA, scoreB), proof);

        m.status = Status.Finalized;
        m.outcome = outcome;
        m.finalScores = [scoreA, scoreB];
        if (outcome != OUTCOME_VOID) {
            _record(m, 0, _resultFor(outcome, OUTCOME_A_WINS, OUTCOME_B_WINS), scoreA);
            _record(m, 1, _resultFor(outcome, OUTCOME_B_WINS, OUTCOME_A_WINS), scoreB);
        }
        // The winner may mint their (still encrypted) basket: the minter gets ACL on its weights.
        if (basketMinter != address(0) && (outcome == OUTCOME_A_WINS || outcome == OUTCOME_B_WINS) && !m.forfeit) {
            euint32[6] storage w = s.weights[outcome == OUTCOME_A_WINS ? 0 : 1];
            for (uint256 i; i < ASSET_COUNT; ++i) FHE.allow(w[i], basketMinter);
        }
        emit MatchFinalized(id, outcome, scoreA, scoreB);
    }

    // ---------------------------------------------------------------- views

    function tableStakes() external view returns (uint64[3] memory) {
        return _tableStakes;
    }

    function mutationOffset(uint8 k) public view returns (uint32) {
        return k == 0 ? _offset0 : (k == 1 ? _offset1 : _offset2);
    }

    function mutationOffsets() external view returns (uint32[3] memory) {
        return [_offset0, _offset1, _offset2];
    }

    function getMatch(uint256 id) external view returns (Match memory) {
        return _matches[id];
    }

    /// @notice Encrypted weight handles of `player` (only `player` can decrypt them).
    function weightHandles(uint256 id, address player) external view returns (euint32[6] memory) {
        Match storage m = _matches[id];
        return _sealed[id].weights[_sideOf(m, id, player)];
    }

    /// @notice Encrypted score accumulators of `player` (only `player` can decrypt them).
    function scoreHandles(uint256 id, address player) external view returns (euint32 pos, euint32 neg) {
        Match storage m = _matches[id];
        uint8 side = _sideOf(m, id, player);
        return (_sealed[id].pos[side], _sealed[id].neg[side]);
    }

    function validityHandle(uint256 id, address player) external view returns (ebool) {
        Match storage m = _matches[id];
        return _sealed[id].valid[_sideOf(m, id, player)];
    }

    function mutationHandles(uint256 id, uint8 k) external view returns (euint16 kind, euint16 asset) {
        return (_sealed[id].mutationKinds[k], _sealed[id].mutationAssets[k]);
    }

    function leadHandle(uint256 id) external view returns (euint8) {
        return _sealed[id].lead;
    }

    function outcomeHandles(uint256 id) external view returns (euint8 outcome, euint32 scoreA, euint32 scoreB) {
        Sealed storage s = _sealed[id];
        return (s.outcome, s.finalScores[0], s.finalScores[1]);
    }

    function getProfile(address player) external view returns (Profile memory) {
        return _profiles[player];
    }

    function historyOf(address player) external view returns (uint256[] memory) {
        return _history[player];
    }


    // ---------------------------------------------------------------- internals: lobby

    /// @dev Kind in [0,3) and asset in [0,6) for each mutation, from the encrypted PRNG.
    ///      `rem` on a 16-bit draw has a negligible bias (< 1e-4).
    function _drawMutations(uint256 id) internal virtual {
        Sealed storage s = _sealed[id];
        for (uint256 k; k < MUTATION_COUNT; ++k) {
            euint16 kind = FHE.rem(FHE.randEuint16(), 3);
            euint16 asset = FHE.rem(FHE.randEuint16(), uint16(ASSET_COUNT));
            FHE.allowThis(kind);
            FHE.allowThis(asset);
            s.mutationKinds[k] = kind;
            s.mutationAssets[k] = asset;
        }
    }

    // ---------------------------------------------------------------- internals: baskets

    function _readWeights(
        externalEuint8[6] calldata weights,
        bytes calldata proof
    ) private returns (euint32[6] memory w) {
        for (uint256 i; i < ASSET_COUNT; ++i) {
            w[i] = FHE.asEuint32(FHE.fromExternal(weights[i], proof));
        }
    }

    /// @dev Encrypted rule check: total = 20 units (100 %) and 2 to 6 non-zero legs. Weights are
    ///      non-negative 8-bit inputs widened to 32 bits, so the sum cannot wrap and a total of 20
    ///      already bounds every single weight to 20.
    function _validate(euint32[6] memory w) private returns (ebool) {
        euint32 sum = w[0];
        euint32 legs = FHE.asEuint32(FHE.ne(w[0], 0));
        for (uint256 i = 1; i < ASSET_COUNT; ++i) {
            sum = FHE.add(sum, w[i]);
            legs = FHE.add(legs, FHE.asEuint32(FHE.ne(w[i], 0)));
        }
        ebool legsOk = FHE.and(FHE.ge(legs, MIN_LEGS), FHE.le(legs, MAX_LEGS));
        return FHE.and(FHE.eq(sum, FULL_BASKET_UNITS), legsOk);
    }

    function _storeWeight(Sealed storage s, Match storage m, uint8 side, uint256 i, euint32 w) private {
        FHE.allowThis(w);
        _allowSide(w, m, side);
        s.weights[side][i] = w;
    }

    /// @dev The player and their match delegate may decrypt the value, nobody else.
    function _allowSide(euint32 v, Match storage m, uint8 side) private {
        FHE.allow(v, m.players[side]);
        if (m.sessions[side] != address(0)) FHE.allow(v, m.sessions[side]);
    }

    function _allowSide(ebool v, Match storage m, uint8 side) private {
        FHE.allow(v, m.players[side]);
        if (m.sessions[side] != address(0)) FHE.allow(v, m.sessions[side]);
    }

    // ---------------------------------------------------------------- internals: duel

    function _startDuel(uint256 id) private {
        Match storage m = _matches[id];
        Sealed storage s = _sealed[id];
        m.status = Status.Live;
        m.startAt = uint64(block.timestamp) + gridSeconds;
        m.endAt = m.startAt + duelSeconds;
        uint256 roundId = oracle.latestRoundId();
        m.startRoundId = roundId;
        m.lastRoundId = roundId;
        for (uint256 i; i < ASSET_COUNT; ++i) m.multipliers[i] = 1;
        for (uint8 side; side < 2; ++side) {
            euint32 zero = FHE.asEuint32(0);
            _storeScore(s, m, side, zero, zero);
        }
        // The mutations were drawn at the join, before either basket existed. Both baskets are now
        // locked, so all three become publicly decryptable at once: the KMS works during the grid.
        for (uint8 k; k < MUTATION_COUNT; ++k) {
            FHE.makePubliclyDecryptable(s.mutationKinds[k]);
            FHE.makePubliclyDecryptable(s.mutationAssets[k]);
            emit MutationRevealed(id, k, FHE.toBytes32(s.mutationKinds[k]), FHE.toBytes32(s.mutationAssets[k]));
        }
        m.mutationsRevealed = MUTATION_COUNT;
        emit DuelStarted(id, m.startAt, m.endAt, roundId);
    }

    /// @dev Accrues both players' scores from the last checkpoint to `roundId`. A FREEZE that
    ///      expired inside the segment splits it at `frozenUntil`, so the frozen asset contributes
    ///      exactly nothing over its freeze window, whenever the checkpoint is triggered.
    function _checkpoint(uint256 id, uint256 roundId) private {
        Match storage m = _matches[id];
        // Scores count from the green light: price moves during the grid are skipped. A round
        // pushed long before the start (an oracle left idle between games) would score the whole
        // idle period as race moves: the race then starts at the first round after the light.
        uint256 base = oracle.roundAtOrBefore(m.startAt);
        (uint64 baseAt, ) = oracle.getRound(base);
        if (baseAt + START_MAX_AGE < m.startAt) {
            if (roundId <= base) return;
            base += 1;
        }
        if (base > m.lastRoundId) m.lastRoundId = base;
        if (roundId <= m.lastRoundId) return;
        if (m.frozenAsset != NO_ASSET) {
            (uint64 t, ) = oracle.getRound(roundId);
            if (t <= m.frozenUntil) {
                _accrue(id, roundId, m.frozenAsset);
            } else {
                uint256 split = oracle.roundAtOrBefore(m.frozenUntil);
                if (split > m.lastRoundId) _accrue(id, split, m.frozenAsset);
                m.frozenAsset = NO_ASSET;
                if (roundId > m.lastRoundId) _accrue(id, roundId, NO_ASSET);
            }
        } else {
            _accrue(id, roundId, NO_ASSET);
        }
        emit Checkpoint(id, roundId);
    }

    function _accrue(uint256 id, uint256 toRound, uint8 excluded) private {
        Match storage m = _matches[id];
        Sealed storage s = _sealed[id];
        (, uint64[6] memory p0) = oracle.getRound(m.lastRoundId);
        (, uint64[6] memory p1) = oracle.getRound(toRound);
        euint32[2] memory pos = s.pos;
        euint32[2] memory neg = s.neg;
        bool touched;
        for (uint256 i; i < ASSET_COUNT; ++i) {
            if (i == excluded) continue;
            int256 r = ((int256(uint256(p1[i])) - int256(uint256(p0[i]))) * RETURN_SCALE) / int256(uint256(p0[i]));
            if (r > MAX_SEGMENT_RETURN) r = MAX_SEGMENT_RETURN;
            if (r < -MAX_SEGMENT_RETURN) r = -MAX_SEGMENT_RETURN;
            if (r == 0) continue;
            uint32 mag = uint32(uint256(r > 0 ? r : -r)) * m.multipliers[i];
            for (uint8 side; side < 2; ++side) {
                euint32 term = FHE.mul(s.weights[side][i], mag);
                if (r > 0) pos[side] = FHE.add(pos[side], term);
                else neg[side] = FHE.add(neg[side], term);
            }
            touched = true;
        }
        m.lastRoundId = toRound;
        if (!touched) return;
        for (uint8 side; side < 2; ++side) {
            _storeScore(s, m, side, pos[side], neg[side]);
        }
    }

    function _storeScore(Sealed storage s, Match storage m, uint8 side, euint32 pos, euint32 neg) private {
        FHE.allowThis(pos);
        FHE.allowThis(neg);
        _allowSide(pos, m, side);
        _allowSide(neg, m, side);
        s.pos[side] = pos;
        s.neg[side] = neg;
    }

    /// @dev A ahead of B  <=>  posA - negA > posB - negB  <=>  posA + negB > posB + negA.
    function _compare(Sealed storage s) private returns (ebool aAhead, ebool bAhead) {
        euint32 a = FHE.add(s.pos[0], s.neg[1]);
        euint32 b = FHE.add(s.pos[1], s.neg[0]);
        aAhead = FHE.gt(a, b);
        bAhead = FHE.gt(b, a);
    }

    // ---------------------------------------------------------------- internals: settlement

    /// @dev Pays the pot with encrypted amounts chosen by encrypted conditions:
    ///      both funded -> winner takes 2 x stake x 95 % (fee to treasury), draw refunds the stake;
    ///      someone unfunded -> void, everyone gets back exactly what they paid.
    function _settleFunds(uint256 id, ebool winA, ebool winB) private {
        Match storage m = _matches[id];
        Sealed storage s = _sealed[id];
        uint64 stake = _tableStakes[m.table];
        uint64 prize = uint64((uint256(stake) * 2 * PAYOUT_BPS) / 10_000);

        ebool ok = FHE.and(s.funded[0], s.funded[1]);
        euint64 zero = FHE.asEuint64(0);
        euint64 eStake = FHE.asEuint64(stake);
        euint64 ePrize = FHE.asEuint64(prize);

        euint64 payA = FHE.select(ok, FHE.select(winA, ePrize, FHE.select(winB, zero, eStake)), s.paid[0]);
        euint64 payB = FHE.select(ok, FHE.select(winB, ePrize, FHE.select(winA, zero, eStake)), s.paid[1]);
        euint64 fee = FHE.select(FHE.and(ok, FHE.or(winA, winB)), FHE.asEuint64(stake * 2 - prize), zero);
        _pay(m.players[0], payA);
        _pay(m.players[1], payB);
        _pay(treasury, fee);

        euint8 outcome = FHE.select(
            ok,
            FHE.select(winA, FHE.asEuint8(OUTCOME_A_WINS), FHE.select(winB, FHE.asEuint8(OUTCOME_B_WINS), FHE.asEuint8(OUTCOME_DRAW))),
            FHE.asEuint8(OUTCOME_VOID)
        );
        FHE.allowThis(outcome);
        FHE.makePubliclyDecryptable(outcome);
        s.outcome = outcome;

        // Final scores, offset to stay unsigned: score = pos + 2^31 - neg.
        for (uint8 side; side < 2; ++side) {
            euint32 fs = FHE.sub(FHE.add(s.pos[side], SCORE_OFFSET), s.neg[side]);
            FHE.allowThis(fs);
            FHE.makePubliclyDecryptable(fs);
            s.finalScores[side] = fs;
        }
        emit MatchSettled(id, m.forfeit, FHE.toBytes32(outcome));
    }

    function _pay(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(to, amount);
    }

    function _record(Match storage m, uint8 side, int8 result, uint32 offsetScore) private {
        Profile storage p = _profiles[m.players[side]];
        int64 score = int64(uint64(offsetScore)) - int64(uint64(SCORE_OFFSET));
        p.played += 1;
        p.totalScore += score;
        if (p.played == 1 || score > p.bestScore) p.bestScore = score;
        p.rebalancesUsed += m.rebalances[side];
        if (result > 0) {
            p.wins += 1;
            p.streak += 1;
            if (p.streak > p.bestStreak) p.bestStreak = p.streak;
            p.points += WIN_POINTS;
            p.mutationsSurvived += m.mutationsApplied;
        } else if (result < 0) {
            p.losses += 1;
            p.streak = 0;
            p.points = p.points > LOSS_POINTS ? p.points - LOSS_POINTS : 0;
        } else {
            p.draws += 1;
        }
    }

    function _resultFor(uint8 outcome, uint8 winCode, uint8 lossCode) private pure returns (int8) {
        if (outcome == winCode) return 1;
        if (outcome == lossCode) return -1;
        return 0;
    }

    /// @dev A player or their match delegate.
    function _sideOf(Match storage m, uint256 id, address account) private view returns (uint8) {
        if (m.players[0] == account || (m.sessions[0] != address(0) && m.sessions[0] == account)) return 0;
        if (m.players[1] == account || (m.sessions[1] != address(0) && m.sessions[1] == account)) return 1;
        revert NotPlayer(id, account);
    }

}
