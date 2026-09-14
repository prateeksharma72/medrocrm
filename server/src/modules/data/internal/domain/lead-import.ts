import type { CreateLeadInput } from '../../../lead/index.js';
import { LEAD_IMPORT_FIELDS } from '../../dto/data.dto.js';

export { LEAD_IMPORT_FIELDS };

/**
 * One spreadsheet row → one `CreateLeadInput` (FR-12.2, FR-02.2's CSV channel).
 *
 * Pure: lookups come in, errors go out, nothing touches the database. The same
 * function validates the preview and the real run, so the preview's error count
 * is the run's error count.
 */
export type LeadImportField = (typeof LEAD_IMPORT_FIELDS)[number];

export type ImportMapping = Partial<Record<LeadImportField, string>>;

export interface ImportDefaults {
  readonly sourceId: string;
  readonly businessLine: 'services' | 'medroworks' | 'both';
}

export interface ImportLookups {
  /** Sub-source key → its id and its parent source. */
  readonly subSources: ReadonlyMap<string, { id: string; parentId: string }>;
  /** Territory code (IN, AE, US…) → id. */
  readonly territories: ReadonlyMap<string, string>;
}

export interface RowError {
  readonly field: string;
  readonly detail: string;
}

export interface MappedRow {
  readonly input: CreateLeadInput | null;
  readonly errors: RowError[];
}

/** Lead fields the "update" strategy may overwrite, and the merge's column names. */
export const UPDATABLE_FROM_IMPORT = {
  firstName: 'first_name',
  lastName: 'last_name',
  company: 'company',
  website: 'website',
  linkedinUrl: 'linkedin_url',
  campaign: 'campaign',
} as const;

const SYNONYMS: Record<LeadImportField, readonly string[]> = {
  firstName: ['firstname', 'first', 'givenname', 'fname'],
  lastName: ['lastname', 'last', 'surname', 'familyname', 'lname'],
  company: ['company', 'companyname', 'organisation', 'organization', 'account', 'business'],
  email: ['email', 'emailaddress', 'workemail', 'mail'],
  secondaryEmail: ['secondaryemail', 'email2', 'otheremail', 'personalemail'],
  phone: ['phone', 'phonenumber', 'mobile', 'mobilephone', 'telephone', 'contactnumber'],
  secondaryPhone: ['secondaryphone', 'phone2', 'otherphone', 'workphone'],
  linkedinUrl: ['linkedin', 'linkedinurl', 'linkedinprofile'],
  website: ['website', 'web', 'url', 'companywebsite', 'domain'],
  campaign: ['campaign', 'campaignname', 'utmcampaign'],
  businessLine: ['businessline', 'line', 'lineofbusiness', 'product'],
  subSource: ['subsource', 'source', 'leadsource', 'channel'],
  territory: ['territory', 'region', 'country'],
  serviceInterest: ['serviceinterest', 'services', 'interest', 'interests'],
};

const normaliseHeader = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A best-guess mapping from the headers, for the wizard to start from. */
export function suggestMapping(headers: readonly string[]): ImportMapping {
  const mapping: ImportMapping = {};
  const taken = new Set<string>();
  for (const field of LEAD_IMPORT_FIELDS) {
    const match = headers.find(
      (header) => !taken.has(header) && SYNONYMS[field].includes(normaliseHeader(header)),
    );
    if (match) {
      mapping[field] = match;
      taken.add(match);
    }
  }
  return mapping;
}

/** Headers named by a mapping that the file does not have. */
export function unknownColumns(mapping: ImportMapping, headers: readonly string[]): string[] {
  return Object.values(mapping).filter((header) => header && !headers.includes(header));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BUSINESS_LINES = new Set(['services', 'medroworks', 'both']);

export function mapLeadRow(
  headers: readonly string[],
  row: readonly string[],
  mapping: ImportMapping,
  defaults: ImportDefaults,
  lookups: ImportLookups,
): MappedRow {
  const errors: RowError[] = [];
  const get = (field: LeadImportField): string | null => {
    const header = mapping[field];
    if (!header) return null;
    const index = headers.indexOf(header);
    const value = index >= 0 ? (row[index] ?? '').trim() : '';
    return value === '' ? null : value;
  };

  const emails = [get('email'), get('secondaryEmail')].filter((v): v is string => v !== null);
  for (const email of emails) {
    if (!EMAIL.test(email)) errors.push({ field: 'email', detail: `"${email}" is not an email address.` });
  }
  const phones = [get('phone'), get('secondaryPhone')].filter((v): v is string => v !== null);

  const businessLineRaw = get('businessLine')?.toLowerCase() ?? null;
  if (businessLineRaw && !BUSINESS_LINES.has(businessLineRaw)) {
    errors.push({ field: 'businessLine', detail: `"${businessLineRaw}" is not services, medroworks or both.` });
  }

  let sourceId = defaults.sourceId;
  let subSourceId: string | null = null;
  const subSourceKey = get('subSource');
  if (subSourceKey) {
    const found = lookups.subSources.get(subSourceKey.toLowerCase());
    if (found) {
      sourceId = found.parentId;
      subSourceId = found.id;
    } else {
      errors.push({ field: 'subSource', detail: `Unknown sub-source "${subSourceKey}".` });
    }
  }

  let territoryId: string | null = null;
  const territoryCode = get('territory');
  if (territoryCode) {
    territoryId = lookups.territories.get(territoryCode.toUpperCase()) ?? null;
    if (!territoryId) errors.push({ field: 'territory', detail: `Unknown territory "${territoryCode}".` });
  }

  const firstName = get('firstName');
  const lastName = get('lastName');
  const company = get('company');
  const linkedinUrl = get('linkedinUrl');

  // FR-02.1's mandatory fields, checked here too so the preview reports them.
  if (!firstName && !lastName && !company) {
    errors.push({ field: 'company', detail: 'A row needs a name or a company.' });
  }
  if (emails.length === 0 && phones.length === 0 && !linkedinUrl) {
    errors.push({ field: 'email', detail: 'A row needs an email, a phone or a LinkedIn URL.' });
  }

  if (errors.length > 0) return { input: null, errors };

  return {
    errors,
    input: {
      firstName,
      lastName,
      company,
      emails,
      phones,
      linkedinUrl,
      website: get('website'),
      campaign: get('campaign'),
      sourceId,
      subSourceId,
      territoryId,
      businessLine: (businessLineRaw ?? defaults.businessLine) as ImportDefaults['businessLine'],
      serviceInterest: (get('serviceInterest') ?? '')
        .split(/[;,|]/)
        .map((value) => value.trim())
        .filter(Boolean),
    },
  };
}

/** The plain fields a mapped row actually supplies — what "update" may write. */
export function suppliedUpdatableFields(
  input: CreateLeadInput,
): Partial<Record<keyof typeof UPDATABLE_FROM_IMPORT, string>> {
  const fields: Partial<Record<keyof typeof UPDATABLE_FROM_IMPORT, string>> = {};
  for (const key of Object.keys(UPDATABLE_FROM_IMPORT) as Array<keyof typeof UPDATABLE_FROM_IMPORT>) {
    const value = input[key];
    if (typeof value === 'string' && value !== '') fields[key] = value;
  }
  return fields;
}
