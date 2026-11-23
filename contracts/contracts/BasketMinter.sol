// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint32, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {DarwinArena} from "./DarwinArena.sol";

/// @title BasketMinter
/// @notice "Mint this basket": the winner of a duel receives a real basket of the six Zama
///         confidential tokens (cWETH, cWBTC, cZAMA, cXAUt, cPENDLE, ctGBP) in the proportions of
///         their final basket, without the composition ever being decrypted.
/// @dev Amount of token i = encrypted weight (units of 5 %) x public `unitAmounts[i]`, computed
///      with FHE and paid with an ERC-7984 confidential transfer from this contract's reserves.
///      The arena grants this contract ACL on the winner's weights at finalisation.
///      Reserves are funded by wrapping the public-mint underlyings of the Sepolia wrappers.
contract BasketMinter is ZamaEthereumConfig, Ownable2Step {
    DarwinArena public immutable arena;
    IERC7984[6] private _tokens;
    /// @notice Confidential token base units minted per weight unit (5 % of the basket).
    uint64[6] private _unitAmounts;

    mapping(uint256 id => bool) public minted;

    error NotWinner(uint256 id, address account);
    error AlreadyMinted(uint256 id);

    event BasketMinted(uint256 indexed id, address indexed winner);
    event UnitAmountsSet(uint64[6] unitAmounts);

    constructor(address owner_, DarwinArena arena_, IERC7984[6] memory tokens_, uint64[6] memory unitAmounts_) Ownable(owner_) {
        arena = arena_;
        _tokens = tokens_;
        _unitAmounts = unitAmounts_;
    }

    /// @notice Re-prices the basket (e.g. to keep it worth about the same in USD).
    function setUnitAmounts(uint64[6] calldata unitAmounts_) external onlyOwner {
        _unitAmounts = unitAmounts_;
        emit UnitAmountsSet(unitAmounts_);
    }

    function tokens() external view returns (IERC7984[6] memory) {
        return _tokens;
    }

    function unitAmounts() external view returns (uint64[6] memory) {
        return _unitAmounts;
    }

    /// @notice Sends the caller, winner of match `id`, one confidential transfer per asset with
    ///         an encrypted amount proportional to their encrypted final weight. Once per match.
    function mintBasket(uint256 id) external {
        DarwinArena.Match memory m = arena.getMatch(id);
        uint8 winCode = m.players[0] == msg.sender ? arena.OUTCOME_A_WINS() : arena.OUTCOME_B_WINS();
        if (
            m.status != DarwinArena.Status.Finalized ||
            m.outcome != winCode ||
            m.forfeit ||
            (m.players[0] != msg.sender && m.players[1] != msg.sender)
        ) revert NotWinner(id, msg.sender);
        if (minted[id]) revert AlreadyMinted(id);
        minted[id] = true;

        euint32[6] memory w = arena.weightHandles(id, msg.sender);
        for (uint256 i; i < 6; ++i) {
            euint64 amount = FHE.mul(FHE.asEuint64(w[i]), _unitAmounts[i]);
            FHE.allowTransient(amount, address(_tokens[i]));
            _tokens[i].confidentialTransfer(msg.sender, amount);
        }
        emit BasketMinted(id, msg.sender);
    }
}
