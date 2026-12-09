const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

/** ₹1,23,456.50 from integer paise (Indian digit grouping). */
export const rupees = (paise: number) => inr.format(paise / 100);
