// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint16} from "@fhevm/solidity/lib/FHE.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {DarwinArena} from "../DarwinArena.sol";
import {ArenaPriceOracle} from "../ArenaPriceOracle.sol";

/// @dev Test-only: lets tests pin the mutation draw so each mutation effect can be asserted.
///      Never deployed outside the hardhat network.
contract DarwinArenaHarness is DarwinArena {
    bool public forced;
    uint16[3] private _kinds;
    uint16[3] private _assets;

    constructor(
        address owner_,
        IERC7984 token_,
        ArenaPriceOracle oracle_,
        address treasury_,
        uint64[3] memory tableStakes_,
        Timing memory timing_
    ) DarwinArena(owner_, token_, oracle_, treasury_, tableStakes_, timing_) {}

    function forceMutations(uint16[3] calldata kinds, uint16[3] calldata assets) external {
        forced = true;
        _kinds = kinds;
        _assets = assets;
    }

    function _drawMutations(uint256 id) internal override {
        if (!forced) return super._drawMutations(id);
        Sealed storage s = _sealed[id];
        for (uint256 k; k < MUTATION_COUNT; ++k) {
            euint16 kind = FHE.asEuint16(_kinds[k]);
            euint16 asset = FHE.asEuint16(_assets[k]);
            FHE.allowThis(kind);
            FHE.allowThis(asset);
            s.mutationKinds[k] = kind;
            s.mutationAssets[k] = asset;
        }
    }
}
