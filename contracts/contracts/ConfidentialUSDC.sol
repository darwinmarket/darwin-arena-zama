// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ConfidentialUSDC
/// @notice Test stablecoin for Darwin Arena. Balances and transfers are encrypted (ERC-7984),
///         so nobody can see a player's bankroll or how much they won.
/// @dev The faucet amount is public (it is a constant), every later movement is confidential.
contract ConfidentialUSDC is ERC7984, ZamaEthereumConfig, Ownable2Step {
    /// @notice Amount minted per faucet claim (100 cUSDC, 6 decimals).
    uint64 public constant FAUCET_AMOUNT = 100e6;
    /// @notice Minimum delay between two faucet claims of the same account.
    uint256 public constant FAUCET_COOLDOWN = 1 hours;

    /// @notice Last faucet claim timestamp per account.
    mapping(address account => uint256) public lastClaim;

    error FaucetCooldown(uint256 availableAt);

    event FaucetClaimed(address indexed account);

    constructor(address owner_) ERC7984("Confidential USDC (Darwin test)", "cUSDC", "") Ownable(owner_) {}

    /// @notice Mints FAUCET_AMOUNT encrypted cUSDC to the caller, at most once per cooldown.
    function faucet() external {
        uint256 availableAt = lastClaim[msg.sender] + FAUCET_COOLDOWN;
        if (lastClaim[msg.sender] != 0 && block.timestamp < availableAt) revert FaucetCooldown(availableAt);
        lastClaim[msg.sender] = block.timestamp;
        _mint(msg.sender, FHE.asEuint64(FAUCET_AMOUNT));
        emit FaucetClaimed(msg.sender);
    }

    /// @notice Owner mint, used to fund the bot and for tests.
    function mint(address to, uint64 amount) external onlyOwner {
        _mint(to, FHE.asEuint64(amount));
    }
}
