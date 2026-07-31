import {createHash} from 'crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import path from 'path';
import {inflateRawSync} from 'zlib';

// Fetching and unpacking the CDC/NCHS ICD-10-CM release — public-domain US government works
// (ADR 0014), downloaded once and cached on disk.

// PINNED to FY2026. A floating "latest" URL would let the catalog change underneath a vector index
// built from the previous year, mixing two releases in one index invisibly.
export const ICD10_RELEASE_YEAR = 2026;

const BASE = 'https://ftp.cdc.gov/pub/health_statistics/nchs/publications/ICD10CM/2026';
export const ICD10_SOURCES = {
  codes: {url: `${BASE}/icd10cm-Code%20Descriptions-2026.zip`, orderMember: 'icd10cm-order-2026.txt'},
  tableAndIndex: {
    url: `${BASE}/icd10cm-table%20and%20index-2026.zip`,
    tabularMember: 'icd10cm-tabular-2026.xml',
    indexMember: 'icd10cm-index-2026.xml',
  },
} as const;

// Gitignored: 19 MB of regenerable input does not belong in git history.
export const CACHE_DIR = path.resolve(process.cwd(), '.icd10-cache');

// A checksum mismatch THROWS: these files decide what ~98k rows of a medical code catalog say, so a
// truncated download or a silently-updated upstream must fail the run, not reshape the corpus.
export async function fetchArchive(url: string, fileName: string, expectedSha256?: string): Promise<Buffer> {
  mkdirSync(CACHE_DIR, {recursive: true});
  const cached = path.join(CACHE_DIR, fileName);

  let bytes: Buffer;
  if (existsSync(cached)) {
    bytes = readFileSync(cached);
  } else {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`icd10 download failed: ${response.status} for ${fileName}`);
    bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(cached, bytes);
  }

  const digest = createHash('sha256').update(bytes).digest('hex');
  if (expectedSha256 && digest !== expectedSha256) {
    throw new Error(`icd10 checksum mismatch for ${fileName}: got ${digest}. Delete ${cached} to re-download.`);
  }
  return bytes;
}

// Read one member of a ZIP as UTF-8.
//
// Hand-rolled rather than a dependency: ~50 lines against a format frozen since 1993, versus adding
// a zip library to a Tier-1 service for a script that runs once a year. It also avoids shelling out
// to `unzip`, which exists on a dev Mac and on CI but NOT in the slim node base image.
//
// ZIP64 is unsupported — these archives are 2 MB and 19 MB — and an archive needing it fails loudly
// at the EOCD scan rather than reading garbage.
export function readZipMember(zip: Buffer, memberName: string): string {
  const eocd = findEndOfCentralDirectory(zip);
  const entryCount = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);

  for (let i = 0; i < entryCount; i += 1) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('icd10 zip: corrupt central directory');
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');

    // Match on basename so a repackaged release with a folder prefix still resolves.
    if (path.basename(name) === memberName) {
      const local = zip.readUInt32LE(offset + 42);
      if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error(`icd10 zip: corrupt header for '${memberName}'`);
      // The local header repeats the name/extra lengths and they MAY differ from the central
      // directory's — using the central copy is the classic way to land mid-stream.
      const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return data.toString('utf8');
      if (method === 8) return inflateRawSync(data).toString('utf8');
      throw new Error(`icd10 zip: unsupported compression method ${method}`);
    }
    offset += 46 + nameLength + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
  }

  throw new Error(`icd10 zip: member '${memberName}' not found`);
}

// Scans backwards, because the record sits at the end unless the archive carries a comment.
function findEndOfCentralDirectory(zip: Buffer): number {
  const minimum = Math.max(0, zip.length - 0xffff - 22);
  for (let i = zip.length - 22; i >= minimum; i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('icd10 zip: end-of-central-directory not found (truncated or ZIP64)');
}
