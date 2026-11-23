// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ArenaPriceOracle
/// @notice Round-based USD price feed for the six Darwin Arena assets
///         (index 0..5 = cWETH, cWBTC, cZAMA, cXAUt, cPENDLE, ctGBP underlyings), pushed by keepers.
/// @dev Prices use 1e10 fixed point: sub-cent assets keep precision and BTC still fits a uint64.
///      Rounds are append-only with non-decreasing timestamps, which lets the arena look up
///      "the last price at or before time t" deterministically, whenever settlement is called.
contract ArenaPriceOracle is Ownable2Step {
    uint256 public constant ASSET_COUNT = 6;
    uint256 public constant PRICE_DECIMALS = 10;

    struct Round {
        uint64 timestamp;
        uint64[6] prices;
    }

    Round[] private _rounds;
    mapping(address account => bool) public isUpdater;

    error NotUpdater(address account);
    error ZeroPrice(uint256 asset);
    error NoRounds();
    error NoRoundBefore(uint256 timestamp);

    event UpdaterSet(address indexed account, bool allowed);
    event PricesPushed(uint256 indexed roundId, uint64 timestamp, uint64[6] prices);

    constructor(address owner_) Ownable(owner_) {}

    modifier onlyUpdater() {
        if (!isUpdater[msg.sender]) revert NotUpdater(msg.sender);
        _;
    }

    function setUpdater(address account, bool allowed) external onlyOwner {
        isUpdater[account] = allowed;
        emit UpdaterSet(account, allowed);
    }

    /// @notice Appends a new round stamped with the current block time.
    function pushPrices(uint64[6] calldata prices) external onlyUpdater returns (uint256 roundId) {
        for (uint256 i; i < ASSET_COUNT; ++i) {
            if (prices[i] == 0) revert ZeroPrice(i);
        }
        roundId = _rounds.length;
        _rounds.push(Round({timestamp: uint64(block.timestamp), prices: prices}));
        emit PricesPushed(roundId, uint64(block.timestamp), prices);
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
}
