using Inventory;

namespace Inventory.Tests;

public class LowStockTests
{
    [Fact]
    public void LowStock_ListsSkusAtOrBelowTheThreshold()
    {
        var stock = new Stock();
        stock.Receive("bolt", 10);
        stock.Receive("anvil", 2);
        stock.Receive("cog", 3);
        Assert.Equal(new[] { "anvil", "cog" }, stock.LowStock(3));
    }

    [Fact]
    public void LowStock_UsesAvailableNotOnHand()
    {
        var stock = new Stock();
        stock.Receive("bolt", 10);
        stock.Reserve("bolt", 8);
        Assert.Equal(new[] { "bolt" }, stock.LowStock(2));
    }
}
