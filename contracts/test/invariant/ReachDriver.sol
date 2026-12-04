// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, console} from "forge-std/Test.sol";

/// @notice Drives a fuzzing handler with a fixed pseudo-random sequence (runs of calls from the same starting
/// state, every invariant checked after every call) and returns how often each action succeeded or was refused,
/// and the handler's own counters of the states it reached. A reach test asserts minimums on them, so a handler
/// that stops reaching spends, swaps, approvals or kills makes CI fail instead of passing in silence.
abstract contract ReachDriver is Test {
    struct Outcome {
        uint256[] ok;
        uint256[] refused;
        uint256[] reached;
    }

    /// @dev Bit k set: the k-th argument of this action is a `bool` (the ABI decoder refuses anything but 0 or 1).
    function _boolArgs(bytes4 selector) internal view virtual returns (uint256 mask);

    /// @dev The handler's counters of what this run reached (read before the state is rolled back).
    function _reachedThisRun() internal view virtual returns (uint256[] memory);

    /// @dev The invariant checks; external so that their memory is freed after each call.
    function checkAllNow() external view virtual;

    function _drive(address handler, bytes4[] memory selectors, uint256 runs, uint256 depth, string memory salt)
        internal
        returns (Outcome memory out)
    {
        out.ok = new uint256[](selectors.length);
        out.refused = new uint256[](selectors.length);
        uint256 seed = uint256(keccak256(bytes(salt)));
        for (uint256 run; run < runs; ++run) {
            uint256 snapshot = vm.snapshotState();
            for (uint256 c; c < depth; ++c) {
                seed = uint256(keccak256(abi.encode(seed)));
                uint256 i = seed % selectors.length;
                (bool success,) = handler.call(_callData(selectors[i], seed));
                if (success) ++out.ok[i];
                else ++out.refused[i];
                this.checkAllNow();
            }
            uint256[] memory reached = _reachedThisRun();
            if (out.reached.length == 0) out.reached = new uint256[](reached.length);
            for (uint256 k; k < reached.length; ++k) {
                out.reached[k] += reached[k];
            }
            vm.revertToState(snapshot);
        }
    }

    /// @dev Folds the actions listed twice into one line each and prints one line per action.
    function _print(bytes4[] memory selectors, string[] memory names, Outcome memory out) internal pure {
        for (uint256 i; i < names.length; ++i) {
            uint256 ok = out.ok[i];
            uint256 refused = out.refused[i];
            for (uint256 j = names.length; j < selectors.length; ++j) {
                if (selectors[j] == selectors[i]) {
                    ok += out.ok[j];
                    refused += out.refused[j];
                }
            }
            console.log(string.concat(names[i], ": ok ", vm.toString(ok), ", refused ", vm.toString(refused)));
        }
    }

    /// @dev Six words of arguments (extra calldata is ignored by the ABI decoder), `bool` words masked to 0 or 1.
    function _callData(bytes4 selector, uint256 seed) internal view returns (bytes memory) {
        uint256[6] memory w;
        uint256 mask = _boolArgs(selector);
        for (uint256 k; k < 6; ++k) {
            w[k] = uint256(keccak256(abi.encode(seed, k)));
            if (mask & (1 << k) != 0) w[k] &= 1;
        }
        return abi.encodePacked(selector, w[0], w[1], w[2], w[3], w[4], w[5]);
    }
}
