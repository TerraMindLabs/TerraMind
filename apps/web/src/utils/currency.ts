import { useState, useEffect } from 'react';

export type DisplayCurrency = 'USD' | 'INR';

const USD_TO_INR = 84;

export function formatCost(usdValue?: string | number, currency: DisplayCurrency = 'USD'): string {
  if (usdValue === undefined || usdValue === null || usdValue === '') {
    return currency === 'INR' ? '₹0.00' : '$0.00';
  }
  const numeric = typeof usdValue === 'number'
    ? usdValue
    : parseFloat(String(usdValue).replace(/[^0-9.-]/g, '')) || 0;

  if (currency === 'INR') {
    const inr = numeric * USD_TO_INR;
    return `₹${inr.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `$${numeric.toFixed(2)}`;
}

export function useDisplayCurrency(): DisplayCurrency {
  const [currency, setCurrency] = useState<DisplayCurrency>('USD');

  useEffect(() => {
    let active = true;
    fetch('/api/settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (active && d?.displayCurrency === 'INR') {
          setCurrency('INR');
        }
      })
      .catch(() => {});

    const handler = (ev: Event) => {
      const custom = ev as CustomEvent<DisplayCurrency>;
      if (custom.detail === 'INR' || custom.detail === 'USD') {
        setCurrency(custom.detail);
      }
    };
    window.addEventListener('tm-currency-change', handler);
    return () => {
      active = false;
      window.removeEventListener('tm-currency-change', handler);
    };
  }, []);

  return currency;
}
