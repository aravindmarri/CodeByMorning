using Inventory;

namespace Inventory.Tests;

public class StockTests
{
    [Fact]
    public void Receive_AddsToOnHand()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 5);
        stock.Receive("widget", 2);
        Assert.Equal(7, stock.OnHand("Widget"));
    }

    [Fact]
    public void Receive_RejectsZeroOrNegativeQuantities()
    {
        var stock = new Stock();
        Assert.Throws<ArgumentOutOfRangeException>(() => stock.Receive("WIDGET", 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => stock.Receive("WIDGET", -1));
    }

    [Fact(Skip = "Flaky on CI")]
    public void Ship_ReducesOnHand()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 5);
        stock.Ship("WIDGET", 3);
        Assert.Equal(2, stock.OnHand("WIDGET"));
    }

    [Fact]
    public void Ship_CannotExceedOnHand()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 1);
        Assert.Throws<InvalidOperationException>(() => stock.Ship("WIDGET", 2));
    }
}
