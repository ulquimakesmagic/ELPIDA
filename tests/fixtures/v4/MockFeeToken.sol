// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

// Test-only token that keeps 1% of every transfer (a fee-on-transfer token), for the token-lock tests.
contract MockFeeToken {
    string public constant symbol = "FEE";
    string public constant name = "Fee On Transfer";
    uint8 public constant decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function approve(address spender, uint256 amount) external returns (bool) { allowance[msg.sender][spender] = amount; return true; }
    function transfer(address to, uint256 amount) external returns (bool) { move(msg.sender, to, amount); return true; }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(allowance[from][msg.sender] >= amount, "allowance");
        allowance[from][msg.sender] -= amount;
        move(from, to, amount); return true;
    }
    function move(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "balance");
        uint256 fee = amount / 100;
        balanceOf[from] -= amount; balanceOf[to] += amount - fee;
    }
}
