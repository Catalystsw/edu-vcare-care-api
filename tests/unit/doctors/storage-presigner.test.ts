import {LocalStoragePresigner} from '../../../src/lib/storage/storage.presigner';
import type {StorageConfig} from '../../../src/lib/storage/types';

// Unit: the config-driven local presigner (ADR 0006, spec §6). Asserts key namespacing, that
// presigned URLs are method-bound + expiring, TTL overrides, and the endpoint variant.

const config: StorageConfig = {
  bucket: 'care-test-bucket',
  region: 'us-east-1',
  uploadUrlTtlSeconds: 600,
  downloadUrlTtlSeconds: 300,
};

function makePresigner(overrides: Partial<StorageConfig> = {}): LocalStoragePresigner {
  return new LocalStoragePresigner({...config, ...overrides});
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('LocalStoragePresigner', () => {
  describe('buildKey', () => {
    it('namespaces the key as <prefix>/<ownerPublicId>/<uuidv4>.<ext>', () => {
      const key = makePresigner().buildKey('verification-documents', 'doc-public-1', 'pdf');
      const [prefix, owner, filename] = key.split('/');
      expect(prefix).toBe('verification-documents');
      expect(owner).toBe('doc-public-1');
      const [uuid, ext] = filename.split('.');
      expect(uuid).toMatch(UUID_RE);
      expect(ext).toBe('pdf');
    });

    it('mints a fresh (unique) uuid each call', () => {
      const p = makePresigner();
      const a = p.buildKey('verification-documents', 'doc', 'png');
      const b = p.buildKey('verification-documents', 'doc', 'png');
      expect(a).not.toBe(b);
    });
  });

  describe('presignUpload', () => {
    it('returns the key unchanged and a method-bound, expiring PUT url', async () => {
      const key = 'verification-documents/doc-1/abc.pdf';
      const {uploadUrl, key: returned} = await makePresigner().presignUpload({
        key,
        contentType: 'application/pdf',
      });
      expect(returned).toBe(key);
      expect(uploadUrl).toContain('care-test-bucket');
      expect(uploadUrl).toContain('X-Amz-Method=PUT');
      expect(uploadUrl).toContain('X-Amz-Expires=600');
      expect(uploadUrl).toContain('Content-Type=application%2Fpdf');
    });

    it('honours a per-call expiry override', async () => {
      const {uploadUrl} = await makePresigner().presignUpload({
        key: 'k',
        contentType: 'image/png',
        expiresInSeconds: 42,
      });
      expect(uploadUrl).toContain('X-Amz-Expires=42');
    });
  });

  describe('presignDownload', () => {
    it('returns a short-lived, method-bound GET url string', async () => {
      const url = await makePresigner().presignDownload({key: 'verification-documents/doc-1/abc.pdf'});
      expect(typeof url).toBe('string');
      expect(url).toContain('X-Amz-Method=GET');
      expect(url).toContain('X-Amz-Expires=300');
    });

    it('uses a custom S3-compatible endpoint when configured', async () => {
      const url = await makePresigner({endpoint: 'http://localhost:9000/'}).presignDownload({key: 'k'});
      expect(url.startsWith('http://localhost:9000/care-test-bucket/')).toBe(true);
    });
  });
});
