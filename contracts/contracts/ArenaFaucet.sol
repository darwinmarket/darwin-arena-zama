// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/interfaces/IERC7984ERC20Wrapper.sol";

interface IMintableERC20 {
    function mint(address to, uint256 amount) external;
}

/// @title ArenaFaucet
/// @notice One-click test stake out of a ready reserve: the faucet holds a large encrypted balance of
///         a Zama confidential wrapper (e.g. cUSDCMock, whose USDCMock `mint` is public on Sepolia)
///         and a claim is a single confidential transfer from it. No mint, no wrap at claim time.
///         When the reserve runs low it refills itself (mint + wrap a big chunk) inside the claim
///         that needs it, so it never runs dry. `cooldown` may be zero (no limit).
contract ArenaFaucet is ZamaEthereumConfig {
    IMintableERC20 public immutable underlying;
    IERC7984ERC20Wrapper public immutable wrapper;
    /// @notice Confidential units sent per claim.
    uint256 public immutable amount;
    uint256 public immutable cooldown;
    /// @notice Underlying units minted and wrapped into the reserve per refill.
    uint256 public immutable refillAmount;
    /// @notice Confidential units still in the reserve. Every amount in and out is public (test
    ///         money, fixed claim), so the faucet tracks it in clear.
    uint256 public reserve;

    mapping(address account => uint256) public lastClaim;

    error FaucetCooldown(uint256 availableAt);

    event Claimed(address indexed account, uint256 amount);
    event Refilled(uint256 amount, uint256 reserve);

    constructor(IERC7984ERC20Wrapper wrapper_, uint256 amount_, uint256 cooldown_, uint256 refillAmount_) {
        wrapper = wrapper_;
        underlying = IMintableERC20(wrapper_.underlying());
        amount = amount_;
        cooldown = cooldown_;
        refillAmount = refillAmount_;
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

    /// @notice Tops the reserve up by `times` chunks. Anyone may call it (test money).
    function refill(uint256 times) external {
        for (uint256 i; i < times; ++i) _refill();
    }

    function _claim(address account) private {
        uint256 last = lastClaim[account];
        if (cooldown != 0 && last != 0 && block.timestamp < last + cooldown) revert FaucetCooldown(last + cooldown);
        lastClaim[account] = block.timestamp;
        if (reserve < amount) _refill();
        reserve -= amount;
        euint64 sent = FHE.asEuint64(uint64(amount));
        FHE.allowTransient(sent, address(wrapper));
        wrapper.confidentialTransfer(account, sent);
        emit Claimed(account, amount);
    }

    function _refill() private {
        underlying.mint(address(this), refillAmount);
        wrapper.wrap(address(this), refillAmount);
        reserve += refillAmount;
        emit Refilled(refillAmount, reserve);
    }
}
