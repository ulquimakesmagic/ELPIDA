// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IUsdFeed} from "../src/ElpidaUsdPricing.sol";
import {ElpidaOndoStockFeed} from "./ElpidaOndoStockFeed.sol";

// The EVM wire types of Chainlink CCIP's Router and receiver interfaces.
library NvdaonCcip {
    bytes4 internal constant GENERIC_EXTRA_ARGS_V2_TAG = 0x181dcf10;

    struct TokenAmount {
        address token;
        uint256 amount;
    }

    struct Outbound {
        bytes receiver;
        bytes data;
        TokenAmount[] tokenAmounts;
        address feeToken;
        bytes extraArgs;
    }

    struct Inbound {
        bytes32 messageId;
        uint64 sourceChainSelector;
        bytes sender;
        bytes data;
        TokenAmount[] destTokenAmounts;
    }
}

interface INvdaonCcipRouter {
    function isChainSupported(uint64 selector) external view returns (bool);
    function getFee(uint64 selector, NvdaonCcip.Outbound calldata message) external view returns (uint256);
    function ccipSend(uint64 selector, NvdaonCcip.Outbound calldata message) external payable returns (bytes32);
}

interface INvdaonCcipReceiver {
    function ccipReceive(NvdaonCcip.Inbound calldata message) external;
}

library NvdaonObservation {
    uint8 internal constant DECIMALS = 8;
    uint256 internal constant MAX_PRICE_AGE = 4 days;

    struct Round {
        uint80 id;
        int256 answer;
        uint256 startedAt;
        uint256 updatedAt;
        uint80 answeredInRound;
        uint256 checkedAt;
    }

    function validPrice(Round memory round) internal pure returns (bool) {
        return round.id != 0 && round.answer > 0 && round.answeredInRound >= round.id
            && round.startedAt != 0 && round.startedAt <= round.updatedAt && round.updatedAt <= round.checkedAt
            && round.checkedAt - round.updatedAt <= MAX_PRICE_AGE;
    }
}

/// @notice Relays observations from the pinned BNB NVDAon adapter. Callers can pay for delivery but cannot supply prices.
contract ElpidaNvdaonUsdPublisher {
    ElpidaOndoStockFeed public immutable source;
    INvdaonCcipRouter public immutable router;
    uint64 public immutable destinationSelector;
    address public immutable receiver;
    uint256 public immutable receiverGasLimit;
    uint256 public lastSentAt;

    event ObservationSent(bytes32 indexed messageId, uint80 indexed roundId, uint256 checkedAt, bool paused);
    error BadConfiguration();
    error InvalidPrice();
    error AlreadySent();
    error FeeExceedsValue(uint256 fee);
    error FeeRefundFailed();

    constructor(address source_, address router_, uint64 selector_, address receiver_, uint256 receiverGasLimit_) {
        if (source_.code.length == 0 || router_.code.length == 0 || receiver_ == address(0) || receiverGasLimit_ == 0) {
            revert BadConfiguration();
        }
        source = ElpidaOndoStockFeed(source_);
        router = INvdaonCcipRouter(router_);
        if (source.decimals() != NvdaonObservation.DECIMALS || !router.isChainSupported(selector_)) {
            revert BadConfiguration();
        }
        destinationSelector = selector_;
        receiver = receiver_;
        receiverGasLimit = receiverGasLimit_;
    }

    function quoteFee() external view returns (uint256) {
        return router.getFee(destinationSelector, _message(_observe()));
    }

    function relay() external payable returns (bytes32 messageId) {
        NvdaonObservation.Round memory round = _observe();
        if (round.checkedAt <= lastSentAt) revert AlreadySent();
        NvdaonCcip.Outbound memory message = _message(round);
        uint256 fee = router.getFee(destinationSelector, message);
        if (fee > msg.value) revert FeeExceedsValue(fee);
        lastSentAt = round.checkedAt;
        messageId = router.ccipSend{value: fee}(destinationSelector, message);
        if (msg.value > fee) {
            (bool refunded,) = msg.sender.call{value: msg.value - fee}("");
            if (!refunded) revert FeeRefundFailed();
        }
        emit ObservationSent(messageId, round.id, round.checkedAt, round.answer == 0);
    }

    function _observe() private view returns (NvdaonObservation.Round memory round) {
        round.checkedAt = block.timestamp;
        (, bool paused) = source.sharesOracle().getSValue(source.token());
        // An explicit pause observation carries no price. An unavailable source leaves the receiver to expire.
        if (paused) return round;
        (round.id, round.answer, round.startedAt, round.updatedAt, round.answeredInRound) = source.latestRoundData();
        if (!NvdaonObservation.validPrice(round)) revert InvalidPrice();
    }

    function _message(NvdaonObservation.Round memory round) private view returns (NvdaonCcip.Outbound memory) {
        return NvdaonCcip.Outbound({
            receiver: abi.encode(receiver),
            data: abi.encode(round),
            tokenAmounts: new NvdaonCcip.TokenAmount[](0),
            feeToken: address(0),
            extraArgs: abi.encodeWithSelector(NvdaonCcip.GENERIC_EXTRA_ARGS_V2_TAG, receiverGasLimit, true)
        });
    }
}

/// @notice HyperEVM feed restricted to the configured CCIP router and BNB publisher.
contract ElpidaHyperevmNvdaonUsdFeed is IUsdFeed, INvdaonCcipReceiver {
    uint8 public constant decimals = NvdaonObservation.DECIMALS;
    string public constant description = "NVDAon / USD";
    address public immutable token;
    address public immutable router;
    uint64 public immutable sourceSelector;
    address public immutable publisher;
    uint256 public immutable maxStatusAge;
    bytes32 private immutable publisherSenderHash;

    uint256 public lastCheckedAt;
    bool public paused;
    NvdaonObservation.Round private latest;

    event ObservationReceived(bytes32 indexed messageId, uint80 indexed roundId, uint256 checkedAt, bool paused);
    error BadConfiguration();
    error UnauthorizedDelivery();
    error InvalidObservation();
    error EarlierObservation();
    error PriceUnavailable();

    constructor(address token_, address router_, uint64 selector_, address publisher_, uint256 maxStatusAge_) {
        if (token_.code.length == 0 || router_.code.length == 0 || selector_ == 0 || publisher_ == address(0)
            || maxStatusAge_ == 0 || maxStatusAge_ > NvdaonObservation.MAX_PRICE_AGE) revert BadConfiguration();
        token = token_;
        router = router_;
        sourceSelector = selector_;
        publisher = publisher_;
        publisherSenderHash = keccak256(abi.encode(publisher_));
        maxStatusAge = maxStatusAge_;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(INvdaonCcipReceiver).interfaceId || interfaceId == 0x01ffc9a7;
    }

    function ccipReceive(NvdaonCcip.Inbound calldata message) external {
        if (msg.sender != router || message.sourceChainSelector != sourceSelector
            || keccak256(message.sender) != publisherSenderHash) revert UnauthorizedDelivery();
        if (message.destTokenAmounts.length != 0 || message.data.length != 192) revert InvalidObservation();
        NvdaonObservation.Round memory round = abi.decode(message.data, (NvdaonObservation.Round));
        if (round.checkedAt <= lastCheckedAt) revert EarlierObservation();
        if (round.checkedAt > block.timestamp || block.timestamp - round.checkedAt > maxStatusAge) {
            revert InvalidObservation();
        }

        bool isPaused = round.answer == 0;
        if (isPaused) {
            if (round.id != 0 || round.startedAt != 0 || round.updatedAt != 0 || round.answeredInRound != 0) {
                revert InvalidObservation();
            }
        } else {
            if (!NvdaonObservation.validPrice(round) || block.timestamp - round.updatedAt > NvdaonObservation.MAX_PRICE_AGE) {
                revert InvalidObservation();
            }
            if (round.id < latest.id || round.updatedAt < latest.updatedAt) revert EarlierObservation();
            latest = round;
        }
        paused = isPaused;
        lastCheckedAt = round.checkedAt;
        emit ObservationReceived(message.messageId, round.id, round.checkedAt, isPaused);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        NvdaonObservation.Round memory round = latest;
        if (paused || round.id == 0 || block.timestamp - lastCheckedAt > maxStatusAge
            || block.timestamp - round.updatedAt > NvdaonObservation.MAX_PRICE_AGE) revert PriceUnavailable();
        return (round.id, round.answer, round.startedAt, round.updatedAt, round.answeredInRound);
    }
}
