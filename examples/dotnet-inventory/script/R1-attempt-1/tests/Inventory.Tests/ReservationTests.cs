using Inventory;

namespace Inventory.Tests;

public class ReservationTests
{
    [Fact]
    public void Reserve_ReducesAvailableButNotOnHand()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 5);
        stock.Reserve("WIDGET", 2);
        Assert.Equal(5, stock.OnHand("WIDGET"));
        Assert.Equal(3, stock.Available("WIDGET"));
    }

    [Fact]
    public void Reserve_CannotExceedOnHand()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 2);
        Assert.Throws<InvalidOperationException>(() => stock.Reserve("WIDGET", 3));
    }

    [Fact]
    public void Reserve_CountsEarlierReservations()
    {
        var stock = new Stock();
        stock.Receive("WIDGET", 5);
        stock.Reserve("WIDGET", 4);
        Assert.Throws<InvalidOperationException>(() => stock.Reserve("WIDGET", 2));
        Assert.Equal(1, stock.Available("WIDGET"));
    }
}
