// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice A careful vault. These words in comments must stay unread:
/// tx.origin, selfdestruct, delegatecall, block.timestamp % 2, to.call{value: x}("")
contract SafeVault {
    error NotOwner();
    error Failed();

    event OwnerChanged(address indexed previous, address indexed next);
    event FeeChanged(uint256 previous, uint256 next);

    address public owner;
    uint256 public feeBps;
    uint256 private locked = 1;
    mapping(address => uint256) public balances;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        require(locked == 1, "reentrant");
        locked = 2;
        _;
        locked = 1;
    }

    constructor(address first) {
        owner = first;
    }

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw(uint256 amount) external nonReentrant {
        balances[msg.sender] -= amount;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        if (!ok) revert Failed();
    }

    function setOwner(address next) external onlyOwner {
        emit OwnerChanged(owner, next);
        owner = next;
    }

    function setFee(uint256 next) external onlyOwner {
        emit FeeChanged(feeBps, next);
        feeBps = next;
    }

    function deadlinePassed(uint256 deadline) external view returns (bool) {
        return block.timestamp > deadline;
    }
}
