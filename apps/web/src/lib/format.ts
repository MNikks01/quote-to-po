const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });

/** ₹1,23,456.50 from integer paise (Indian digit grouping). */
export const rupees = (paise: number) => inr.format(paise / 100);
export const when = (iso: string) => iso.slice(0, 16).replace("T", " ");

/** Status words as people say them: needs_review becomes "needs review". */
export const label = (s: string) => s.replaceAll("_", " ");
