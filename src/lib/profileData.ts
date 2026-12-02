/**
 * What "Clear profile data" deletes, and what it never touches. The profile is only statistics and records of
 * how the reader did: all of it can be rebuilt by reading invoices again. Everything a person taught or
 * approved, and the ledger that remembers which invoices were read, is learned data and is never deleted here.
 */
export const PROFILE_TABLES: { table: string; what: string; /** The column every row has, for a delete that matches all rows. */ any: string }[] = [
  { table: 'rate_con_extractions', what: 'what the reader extracted from each rate con (yes/no per field)', any: 'broker_key' },
  { table: 'rate_con_page_stats', what: 'page counts per kind of page and broker', any: 'broker_key' },
  { table: 'rate_con_phrases', what: 'how often each heading or field label was seen', any: 'broker_key' },
  { table: 'rate_con_positions', what: 'where in a packet each kind of page sits', any: 'kind' },
  { table: 'rate_con_layouts', what: 'layout fingerprints per broker', any: 'broker_key' },
];

/** Learned data, listed for the confirmation. None of these is ever deleted by the profile. */
export const KEPT_DATA = [
  'Taught rules (rate_con_rules)',
  'Broker facts, sightings and learned batches, and approvals (broker_facts, broker_sightings, broker_learned_batches)',
  'Broker directory and the ledger of invoices already read (broker_directory, broker_invoice_reads)',
  'Broker logos (broker_logos)',
  'Carrier invoice pages (carrier_invoice_pages)',
  'Ignored domains (ignored_domains)',
];
