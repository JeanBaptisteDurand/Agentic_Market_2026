// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IOracle {
    function price() external view returns (uint256);
}

/// A vault with the usual mistakes, for the tests. Commented code is never read:
// require(tx.origin == owner); selfdestruct(payable(msg.sender));
/* (bool ok, ) = msg.sender.call{value: 1}(""); delegatecall(data); */
contract Vault {
    address public owner;
    uint256 public feeBps;
    mapping(address => uint256) public balances;
    IOracle public oracle;
    address public treasury = 0x1111111111111111111111111111111111111111;

    constructor() {
        owner = msg.sender;
    }

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    // reentrancy: the call goes out before the balance is cleared
    function withdraw() external {
        uint256 amount = balances[msg.sender];
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "tx.origin selfdestruct delegatecall in a string is not code");
        balances[msg.sender] = 0;
    }

    function sweep(address payable to) external {
        require(tx.origin == owner, "not owner");
        to.transfer(address(this).balance);
    }

    function pay(address to, uint256 amount) external {
        require(msg.sender == owner);
        to.call{value: amount}("");
    }

    function setOwner(address newOwner) external {
        owner = newOwner;
    }

    function setFee(uint256 bps) external {
        require(msg.sender == owner, "owner");
        feeBps = bps;
    }

    function lottery() external view returns (uint256) {
        return uint256(keccak256(abi.encodePacked(block.timestamp, block.prevrandao))) % 10;
    }

    function execute(address target, bytes calldata data) external {
        require(msg.sender == owner);
        (bool ok, ) = target.delegatecall(data);
        require(ok);
    }

    function close() external {
        selfdestruct(payable(owner));
    }

    function sum(uint256[] calldata xs) external pure returns (uint256 s) {
        for (uint256 i = 0; i < xs.length; ) {
            unchecked {
                s += xs[i];
            }
            unchecked { ++i; }
        }
    }
}
