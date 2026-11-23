// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IPyth} from "@pythnetwork/pyth-sdk-solidity/IPyth.sol";
import {PythStructs} from "@pythnetwork/pyth-sdk-solidity/PythStructs.sol";

/// @title ArenaPriceOracle
/// @notice Round-based USD price feed for the six Darwin Arena assets
///         (index 0..5 = cWETH, cWBTC, cZAMA, cXAUt, cPENDLE, ctGBP underlyings).
///
/// Three ways to append a round, each tagged with its source:
///  - `pushPyth` (anyone): a signed Pyth Hermes update is posted to the Pyth contract
///    (Wormhole-verified); every asset with a fresh Pyth price takes it (trustless). An asset
///    whose feed is not in the update (e.g. not covered by the API plan) takes the caller's
///    fallback price under the public bounds below. `pythMask` records which assets were
///    Pyth-verified. This is how players' browsers keep prices moving with nothing running.
///  - `pushPrices` (authorised keepers): the optional keeper's market-data push.
///  - `pushPublic` (anyone, bounded fallback): when Pyth is unavailable, a player may push public
///    market prices, but only every `PUBLIC_MIN_SPACING` seconds, each within +/-1 % of the last
///    round and within +/-5 % of the last Pyth round. Players become semi-trusted reporters
///    within those bounds; the source of every round is public.
///
/// @dev Prices use 1e10 fixed point: sub-cent assets keep precision and BTC still fits a uint64.
///      Rounds are append-only with non-decreasing timestamps, which lets the arena look up
///      "the last price at or before time t" deterministically, whenever settlement is called.
contract ArenaPriceOracle is Ownable2Step {
    uint256 public constant ASSET_COUNT = 6;
    uint256 public constant PRICE_DECIMALS = 10;

    uint8 public constant SOURCE_KEEPER = 0;
    uint8 public constant SOURCE_PYTH = 1;
    uint8 public constant SOURCE_PUBLIC = 2;

    /// @notice A Pyth price older than this is rejected by `pushPyth`.
    uint256 public constant PYTH_MAX_AGE = 120;
    uint256 public constant PUBLIC_MIN_SPACING = 20;
    uint256 public constant PUBLIC_MAX_MOVE_BPS = 100; // 1 % vs the last round
    uint256 public constant PUBLIC_MAX_PYTH_DRIFT_BPS = 500; // 5 % vs the last Pyth round

    struct Round {
        uint64 timestamp;
        uint8 source;
        uint8 pythMask; // bit i set = asset i priced by a verified Pyth update
        uint64[6] prices;
    }

    IPyth public immutable pyth;
    bytes32[6] private _feedIds;

    Round[] private _rounds;
    /// @notice 1 + index of the last Pyth round (0 = none yet).
    uint256 public lastPythRoundPlusOne;
    mapping(address account => bool) public isUpdater;

    error NotUpdater(address account);
    error ZeroPrice(uint256 asset);
    error NoRounds();
    error NoRoundBefore(uint256 timestamp);
    error TooSoon(uint256 nextAt);
    error PriceJump(uint256 asset);
    error BadPythPrice(uint256 asset);

    event UpdaterSet(address indexed account, bool allowed);
    event PricesPushed(uint256 indexed roundId, uint64 timestamp, uint64[6] prices, uint8 source);

    constructor(address owner_, IPyth pyth_, bytes32[6] memory feedIds_) Ownable(owner_) {
        pyth = pyth_;
        _feedIds = feedIds_;
    }

    modifier onlyUpdater() {
        if (!isUpdater[msg.sender]) revert NotUpdater(msg.sender);
        _;
    }

    function setUpdater(address account, bool allowed) external onlyOwner {
        isUpdater[account] = allowed;
        emit UpdaterSet(account, allowed);
    }

    // ---------------------------------------------------------------- pushes

    /// @notice Keeper round from market data.
    function pushPrices(uint64[6] calldata prices) external onlyUpdater returns (uint256) {
        for (uint256 i; i < ASSET_COUNT; ++i) if (prices[i] == 0) revert ZeroPrice(i);
        return _append(prices, SOURCE_KEEPER, 0);
    }

    /// @notice Posts a Pyth Hermes update (pays the Pyth fee, refunds the rest) and records a round:
    ///         fresh Pyth prices where available, the caller's bounded fallback elsewhere.
    function pushPyth(bytes[] calldata updateData, uint64[6] calldata fallbackPrices) external payable returns (uint256 roundId) {
        uint256 fee = pyth.getUpdateFee(updateData);
        pyth.updatePriceFeeds{value: fee}(updateData);
        uint64[6] memory prices;
        uint8 mask;
        Round storage last = _rounds.length == 0 ? _emptyRound() : _rounds[_rounds.length - 1];
        for (uint256 i; i < ASSET_COUNT; ++i) {
            try pyth.getPriceNoOlderThan(_feedIds[i], PYTH_MAX_AGE) returns (PythStructs.Price memory p) {
                prices[i] = _toFixed10(p, i);
                mask |= uint8(1 << i);
            } catch {
                // not in this update: bounded fallback, like a public round
                if (_rounds.length == 0) revert NoRounds();
                if (block.timestamp < last.timestamp + PUBLIC_MIN_SPACING) revert TooSoon(last.timestamp + PUBLIC_MIN_SPACING);
                if (fallbackPrices[i] == 0) revert ZeroPrice(i);
                if (!_within(fallbackPrices[i], last.prices[i], PUBLIC_MAX_MOVE_BPS)) revert PriceJump(i);
                prices[i] = fallbackPrices[i];
            }
        }
        if (mask == 0) revert BadPythPrice(ASSET_COUNT);
        roundId = _append(prices, SOURCE_PYTH, mask);
        lastPythRoundPlusOne = roundId + 1;
        if (msg.value > fee) {
            (bool ok, ) = msg.sender.call{value: msg.value - fee}("");
            ok;
        }
    }

    /// @notice Bounded fallback round from public market data, callable by anyone.
    function pushPublic(uint64[6] calldata prices) external returns (uint256) {
        uint256 n = _rounds.length;
        if (n == 0) revert NoRounds();
        Round storage last = _rounds[n - 1];
        if (block.timestamp < last.timestamp + PUBLIC_MIN_SPACING) revert TooSoon(last.timestamp + PUBLIC_MIN_SPACING);
        Round storage pythRound = lastPythRoundPlusOne == 0 ? last : _rounds[lastPythRoundPlusOne - 1];
        for (uint256 i; i < ASSET_COUNT; ++i) {
            if (prices[i] == 0) revert ZeroPrice(i);
            if (!_within(prices[i], last.prices[i], PUBLIC_MAX_MOVE_BPS)) revert PriceJump(i);
            if ((pythRound.pythMask >> i) & 1 == 1 && !_within(prices[i], pythRound.prices[i], PUBLIC_MAX_PYTH_DRIFT_BPS)) revert PriceJump(i);
        }
        return _append(prices, SOURCE_PUBLIC, 0);
    }

    // ---------------------------------------------------------------- views

    function feedIds() external view returns (bytes32[6] memory) {
        return _feedIds;
    }

    function roundCount() external view returns (uint256) {
        return _rounds.length;
    }

    function latestRoundId() public view returns (uint256) {
        if (_rounds.length == 0) revert NoRounds();
        return _rounds.length - 1;
    }

    function getRound(uint256 roundId) external view returns (uint64 timestamp, uint64[6] memory prices) {
        Round storage r = _rounds[roundId];
        return (r.timestamp, r.prices);
    }

    function roundSource(uint256 roundId) external view returns (uint8) {
        return _rounds[roundId].source;
    }

    /// @notice Bit i set when asset i of the round was priced by a verified Pyth update.
    function roundPythMask(uint256 roundId) external view returns (uint8) {
        return _rounds[roundId].pythMask;
    }

    function latest() external view returns (uint256 roundId, uint64 timestamp, uint64[6] memory prices) {
        roundId = latestRoundId();
        Round storage r = _rounds[roundId];
        return (roundId, r.timestamp, r.prices);
    }

    /// @notice Id of the last round whose timestamp is <= `timestamp` (binary search).
    function roundAtOrBefore(uint256 timestamp) public view returns (uint256) {
        uint256 n = _rounds.length;
        if (n == 0 || _rounds[0].timestamp > timestamp) revert NoRoundBefore(timestamp);
        uint256 lo = 0;
        uint256 hi = n - 1;
        while (lo < hi) {
            uint256 mid = (lo + hi + 1) / 2;
            if (_rounds[mid].timestamp <= timestamp) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    }

    // ---------------------------------------------------------------- internals

    function _append(uint64[6] memory prices, uint8 source, uint8 pythMask) private returns (uint256 roundId) {
        roundId = _rounds.length;
        _rounds.push(Round({timestamp: uint64(block.timestamp), source: source, pythMask: pythMask, prices: prices}));
        emit PricesPushed(roundId, uint64(block.timestamp), prices, source);
    }

    Round private _empty;

    function _emptyRound() private view returns (Round storage) {
        return _empty;
    }

    /// @dev Pyth price (mantissa x 10^expo) -> 10-decimal fixed point.
    function _toFixed10(PythStructs.Price memory p, uint256 asset) private pure returns (uint64) {
        if (p.price <= 0) revert BadPythPrice(asset);
        int256 shift = int256(PRICE_DECIMALS) + int256(p.expo);
        uint256 v = uint256(uint64(p.price));
        if (shift >= 0) v *= 10 ** uint256(shift);
        else v /= 10 ** uint256(-shift);
        if (v == 0 || v > type(uint64).max) revert BadPythPrice(asset);
        return uint64(v);
    }

    function _within(uint64 a, uint64 b, uint256 bps) private pure returns (bool) {
        uint256 diff = a > b ? a - b : b - a;
        return diff * 10_000 <= uint256(b) * bps;
    }
}
