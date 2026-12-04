/** Minimal `npm pack`-shaped tarball writer for tests.
 *
 * The install probe compares an installed package with the candidate archive
 * byte for byte, so its tests need a real `.tgz`. No package manager and no
 * `tar` dependency is involved: this writes the ustar records `npm pack`
 * produces (`package/` prefix, regular files only) and gzips them.
 */
import { gzipSync } from 'node:zlib';

function header({ name, size }) {
    const block = Buffer.alloc(512);
    block.write(name, 0, 100, 'utf8');
    block.write('0000644\0', 100, 8);
    block.write('0000000\0', 108, 8);
    block.write('0000000\0', 116, 8);
    block.write(size.toString(8).padStart(11, '0') + '\0', 124, 12);
    block.write('00000000000\0', 136, 12);
    block.write('        ', 148, 8);
    block.write('0', 156, 1);
    block.write('ustar\0', 257, 6);
    block.write('00', 263, 2);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    return block;
}

/**
 * @param {Array<{path: string, content: string | Buffer}>} entries
 *   Paths are relative to the archive root; `package/` is added.
 * @returns {Buffer} gzipped tarball
 */
export function packTarball(entries) {
    const parts = [];
    for (const { path, content } of entries) {
        const body = Buffer.from(content);
        parts.push(header({ name: 'package/' + path, size: body.length }), body);
        const padding = (512 - (body.length % 512)) % 512;
        if (padding) parts.push(Buffer.alloc(padding));
    }
    parts.push(Buffer.alloc(1024));
    return gzipSync(Buffer.concat(parts));
}
