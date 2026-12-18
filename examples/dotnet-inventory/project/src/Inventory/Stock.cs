namespace Inventory;

/// <summary>Quantities on hand per SKU. SKUs are compared without regard to case.</summary>
public sealed class Stock
{
    private readonly Dictionary<string, int> _onHand = new(StringComparer.OrdinalIgnoreCase);

    public void Receive(string sku, int quantity)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sku);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        _onHand[sku] = OnHand(sku) + quantity;
    }

    public int OnHand(string sku) => _onHand.GetValueOrDefault(sku);

    public void Ship(string sku, int quantity)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        if (quantity > OnHand(sku))
        {
            throw new InvalidOperationException($"Cannot ship {quantity} of {sku}: only {OnHand(sku)} on hand.");
        }
        _onHand[sku] = OnHand(sku) - quantity;
    }
}
