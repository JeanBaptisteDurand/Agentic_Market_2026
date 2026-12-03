// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC8004Identity, IERC8004Validation} from "../../src/interfaces/IERC8004.sol";

/// @notice The identity registry, reduced to what our contracts read: `register`, `ownerOf`, and
/// `getMetadata(id, "agentWallet")` returning 20 raw bytes (the wallet is the owner at registration, as on
/// Hedera testnet).
contract MockErc8004Identity is IERC8004Identity {
    uint256 public nextId = 1;
    mapping(uint256 agentId => address) private _owners;
    mapping(uint256 agentId => address) private _wallets;

    function register(string calldata) external returns (uint256 agentId) {
        agentId = nextId++;
        _owners[agentId] = msg.sender;
        _wallets[agentId] = msg.sender;
    }

    function setAgentWallet(uint256 agentId, address wallet) external {
        require(msg.sender == _owners[agentId], "not owner");
        _wallets[agentId] = wallet;
    }

    function ownerOf(uint256 agentId) external view returns (address owner) {
        owner = _owners[agentId];
        require(owner != address(0), "ERC721NonexistentToken");
    }

    function getMetadata(uint256 agentId, string calldata metadataKey) external view returns (bytes memory) {
        if (keccak256(bytes(metadataKey)) == keccak256("agentWallet")) return abi.encodePacked(_wallets[agentId]);
        return "";
    }
}

/// @notice The validation registry with the same interface and rules as the one on Hedera testnet
/// (a response MUST come from the validator named in the request; the tag is a string).
contract MockErc8004Validation is IERC8004Validation {
    struct Status {
        address validatorAddress;
        uint256 agentId;
        uint8 response;
        bytes32 responseHash;
        string responseURI;
        string tag;
        uint256 lastUpdate;
    }

    IERC8004Identity public immutable identity;
    mapping(bytes32 requestHash => Status) private _status;

    constructor(IERC8004Identity identity_) {
        identity = identity_;
    }

    function validationRequest(address validatorAddress, uint256 agentId, string calldata, bytes32 requestHash) external {
        require(identity.ownerOf(agentId) == msg.sender, "Not authorized");
        require(_status[requestHash].validatorAddress == address(0), "exists");
        _status[requestHash].validatorAddress = validatorAddress;
        _status[requestHash].agentId = agentId;
    }

    function validationResponse(
        bytes32 requestHash,
        uint8 response,
        string calldata responseURI,
        bytes32 responseHash,
        string calldata tag
    ) external {
        Status storage s = _status[requestHash];
        require(s.validatorAddress != address(0), "unknown");
        require(msg.sender == s.validatorAddress, "not validator");
        require(response <= 100, "resp>100");
        s.response = response;
        s.responseHash = responseHash;
        s.responseURI = responseURI;
        s.tag = tag;
        s.lastUpdate = block.timestamp;
    }

    function getValidationStatus(bytes32 requestHash)
        external
        view
        returns (address, uint256, uint8, bytes32, string memory, uint256)
    {
        Status storage s = _status[requestHash];
        return (s.validatorAddress, s.agentId, s.response, s.responseHash, s.tag, s.lastUpdate);
    }

    function responseURIOf(bytes32 requestHash) external view returns (string memory) {
        return _status[requestHash].responseURI;
    }
}
