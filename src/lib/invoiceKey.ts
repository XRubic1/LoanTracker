/**
 * How the server files a broker's invoices (brokerKeyOf in the client-analysis function). Anything read by the
 * server's grouping, such as the open balances, is matched by this and not by the page's own brokerKey:
 * the two differ on names like "C.H. Robinson" and "C.H. ROBINSON COMPANY".
 */
export const invoiceKeyOf = (name: string): string =>
  name
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\b(INC|LLC|LTD|CORP|CORPORATION|CO|COMPANY|LP|LLP)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
