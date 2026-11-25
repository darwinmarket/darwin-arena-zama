// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

interface IMintableERC20 {
    function mint(address to, uint256 amount) external;
}

/// @title ArenaFaucet
/// @notice One-click test stake: mints the public underlying of a Zama confidential wrapper
///         (e.g. USDCMock, whose `mint` is public on Sepolia) and wraps it straight to the caller,
///         who receives an encrypted cUSDCMock balance. Rate-limited per account.
contract ArenaFaucet {
    IMintableERC20 public immutable underlying;
    IERC7984ERC20Wrapper public immutable wrapper;
    /// @notice Underlying units minted and wrapped per claim.
    uint256 public immutable amount;
    uint256 public immutable cooldown;

    mapping(address account => uint256) public lastClaim;

    error FaucetCooldown(uint256 availableAt);

    event Claimed(address indexed account, uint256 amount);

    constructor(IERC7984ERC20Wrapper wrapper_, uint256 amount_, uint256 cooldown_) {
        wrapper = wrapper_;
        underlying = IMintableERC20(wrapper_.underlying());
        amount = amount_;
        cooldown = cooldown_;
        IERC20(address(underlying)).approve(address(wrapper_), type(uint256).max);
    }

    function claim() external {
        _claim(msg.sender);
    }

    /// @notice Claims for `account` (test tokens only, same cooldown): lets a player's browser key
    ///         top them up without a wallet prompt.
    function claimFor(address account) external {
        _claim(account);
    }

    function _claim(address account) private {
        uint256 last = lastClaim[account];
        if (last != 0 && block.timestamp < last + cooldown) revert FaucetCooldown(last + cooldown);
        lastClaim[account] = block.timestamp;
        underlying.mint(address(this), amount);
        wrapper.wrap(account, amount);
        emit Claimed(account, amount);
    }
}
