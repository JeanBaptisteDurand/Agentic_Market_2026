// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {MockHtsToken} from "../mocks/MockHtsToken.sol";

/// @notice Every token movement between two accounts (mints and burns aside), in order, with the time it ran.
/// The vault invariants read money where it actually moved, not where the handler thinks it asked it to move.
contract TransferLog {
    struct Entry {
        address token;
        address from;
        address to;
        uint256 value;
        uint64 at;
    }

    Entry[] private _entries;

    function record(address from, address to, uint256 value) external {
        _entries.push(Entry(msg.sender, from, to, value, uint64(block.timestamp)));
    }

    function length() external view returns (uint256) {
        return _entries.length;
    }

    function at(uint256 i) external view returns (Entry memory) {
        return _entries[i];
    }
}

/// @notice `MockHtsToken` (6 decimals, `transferFrom` bounded by the allowance) that writes each transfer to a
/// `TransferLog`. A reverted call leaves no entry: the log's storage reverts with it.
contract RecordingHtsToken is MockHtsToken {
    TransferLog public immutable log;

    constructor(string memory name_, string memory symbol_, TransferLog log_) MockHtsToken(name_, symbol_) {
        log = log_;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (from != address(0) && to != address(0)) log.record(from, to, value);
    }
}
