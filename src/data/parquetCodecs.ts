import type { Compressors } from 'hyparquet';
import { decompress as zstd } from 'fzstd';

/**
 * Decompressors hyparquet does not bring itself (it only knows UNCOMPRESSED and SNAPPY).
 * Converters write ZSTD tables (CS2, Squad, Dota side tables), so every reader in the
 * viewer passes these: a reader without them fails with "unsupported compression codec".
 */
export const COMPRESSORS: Compressors = {
  ZSTD: (input, outputLength) => zstd(input, new Uint8Array(outputLength)),
};
