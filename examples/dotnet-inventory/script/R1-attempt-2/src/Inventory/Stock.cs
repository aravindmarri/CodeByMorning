namespace Inventory;

/// <summary>Quantities on hand per SKU. SKUs are compared without regard to case.</summary>
public sealed class Stock
{
    private readonly Dictionary<string, int> _onHand = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, int> _reserved = new(StringComparer.OrdinalIgnoreCase);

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

    public int Reserved(string sku) => _reserved.GetValueOrDefault(sku);

    /// <summary>What can still be promised to a customer: on hand minus reservations.</summary>
    public int Available(string sku) => OnHand(sku) - Reserved(sku);

    public void Reserve(string sku, int quantity)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(quantity);
        if (quantity > Available(sku))
        {
            throw new InvalidOperationException($"Cannot reserve {quantity} of {sku}: only {Available(sku)} available.");
        }
        _reserved[sku] = Reserved(sku) + quantity;
    }
}
