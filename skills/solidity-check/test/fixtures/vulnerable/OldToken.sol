pragma solidity ^0.4.24;

contract OldToken {
    struct Holder { uint256 balance; uint256 since; }
    mapping(address => Holder) holders;
    uint256 public totalSupply;
    address public admin;

    function OldToken() public {
        admin = msg.sender;
    }

    function mint(address to, uint256 amount) {
        holders[to].balance += amount;
        totalSupply = totalSupply + amount;
    }

    function register(uint256 amount) public {
        Holder h;
        h.balance = amount;
        h.since = now;
    }

    function pick(uint256 n) public view returns (uint256) {
        return uint256(block.blockhash(block.number - 1)) % n;
    }

    function refund(address to, uint256 amount) public {
        require(msg.sender == admin);
        to.send(amount);
    }
}
