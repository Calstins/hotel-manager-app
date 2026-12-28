import { deflateSync, inflateSync } from 'fflate';
/** node:zlib → fflate (raw deflate, used to build and read .xlsx files). */
const zlib = { deflateRawSync: (b: Uint8Array) => Buffer.from(deflateSync(b)), inflateRawSync: (b: Uint8Array) => Buffer.from(inflateSync(b)) };
export default zlib;
export const { deflateRawSync, inflateRawSync } = zlib;
