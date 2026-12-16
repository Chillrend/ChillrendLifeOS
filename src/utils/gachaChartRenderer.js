const zlib = require('node:zlib');

// Crisp 5x7 uppercase + digit + symbol bitmap font (each row is 5 bits, MSB on left)
const FONT_5X7 = {
    ' ': [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
    '0': [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
    '1': [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
    '2': [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
    '3': [0x0E, 0x11, 0x01, 0x06, 0x01, 0x11, 0x0E],
    '4': [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
    '5': [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
    '6': [0x06, 0x08, 0x10, 0x1E, 0x11, 0x11, 0x0E],
    '7': [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
    '8': [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
    '9': [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
    'A': [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
    'B': [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
    'C': [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
    'D': [0x1E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1E],
    'E': [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
    'F': [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
    'G': [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0E],
    'H': [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
    'I': [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
    'J': [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
    'K': [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
    'L': [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
    'M': [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
    'N': [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
    'O': [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
    'P': [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
    'Q': [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
    'R': [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
    'S': [0x0E, 0x11, 0x10, 0x0E, 0x01, 0x11, 0x0E],
    'T': [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
    'U': [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
    'V': [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
    'W': [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
    'X': [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
    'Y': [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
    'Z': [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
    '%': [0x18, 0x19, 0x02, 0x04, 0x08, 0x13, 0x03],
    '.': [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
    ',': [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
    '-': [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
    '+': [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
    ':': [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
    '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
    ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
    '/': [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
    '<': [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
    '>': [0x08, 0x04, 0x02, 0x01, 0x02, 0x04, 0x08],
};

// Precomputed CRC32 table for PNG chunks
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodePng(width, height, rgba) {
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    // Add Sub filter byte per row for better compression
    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowOut = y * (stride + 1);
        const rowIn = y * stride;
        raw[rowOut] = 1; // Sub filter
        for (let i = 0; i < stride; i++) {
            const left = i >= 4 ? rgba[rowIn + i - 4] : 0;
            raw[rowOut + 1 + i] = (rgba[rowIn + i] - left) & 0xFF;
        }
    }

    const compressed = zlib.deflateSync(raw, { level: 6 });

    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', compressed),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function hexToRgb(hex) {
    return [(hex >> 16) & 0xFF, (hex >> 8) & 0xFF, hex & 0xFF];
}

function createCanvas(width, height, bgHex) {
    const data = new Uint8Array(width * height * 4);
    const [r, g, b] = hexToRgb(bgHex);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
    }

    const blendPixel = (x, y, cr, cg, cb, alpha) => {
        if (x < 0 || x >= width || y < 0 || y >= height || alpha <= 0) return;
        const a = alpha > 1 ? 1 : alpha;
        const idx = (y * width + x) * 4;
        const inv = 1 - a;
        data[idx] = Math.round(cr * a + data[idx] * inv);
        data[idx + 1] = Math.round(cg * a + data[idx + 1] * inv);
        data[idx + 2] = Math.round(cb * a + data[idx + 2] * inv);
        data[idx + 3] = 255;
    };

    const fillRect = (x, y, w, h, hex, alpha = 1) => {
        const [cr, cg, cb] = hexToRgb(hex);
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(width, Math.ceil(x + w));
        const y1 = Math.min(height, Math.ceil(y + h));
        for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
                blendPixel(px, py, cr, cg, cb, alpha);
            }
        }
    };

    const strokeRect = (x, y, w, h, hex, alpha = 1) => {
        fillRect(x, y, w, 1, hex, alpha);
        fillRect(x, y + h - 1, w, 1, hex, alpha);
        fillRect(x, y, 1, h, hex, alpha);
        fillRect(x + w - 1, y, 1, h, hex, alpha);
    };

    const drawDashedHLine = (x0, x1, y, hex, alpha = 1, dash = 5, gap = 4) => {
        const [cr, cg, cb] = hexToRgb(hex);
        const py = Math.round(y);
        const start = Math.floor(x0);
        const end = Math.ceil(x1);
        const period = dash + gap;
        for (let px = start; px <= end; px++) {
            if (((px - start) % period) < dash) {
                blendPixel(px, py, cr, cg, cb, alpha);
            }
        }
    };

    const drawDashedVLine = (x, y0, y1, hex, alpha = 1, dash = 5, gap = 4) => {
        const [cr, cg, cb] = hexToRgb(hex);
        const px = Math.round(x);
        const start = Math.floor(y0);
        const end = Math.ceil(y1);
        const period = dash + gap;
        for (let py = start; py <= end; py++) {
            if (((py - start) % period) < dash) {
                blendPixel(px, py, cr, cg, cb, alpha);
                blendPixel(px + 1, py, cr, cg, cb, alpha * 0.5);
            }
        }
    };

    // Anti-aliased thick segment using exact point-to-segment distance
    const drawLineAA = (x0, y0, x1, y1, thickness, hex, alpha = 1) => {
        const [cr, cg, cb] = hexToRgb(hex);
        const half = thickness / 2;
        const pad = Math.ceil(half) + 2;
        const minX = Math.max(0, Math.floor(Math.min(x0, x1)) - pad);
        const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1)) + pad);
        const minY = Math.max(0, Math.floor(Math.min(y0, y1)) - pad);
        const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1)) + pad);

        const dx = x1 - x0;
        const dy = y1 - y0;
        const lenSq = dx * dx + dy * dy;

        for (let py = minY; py <= maxY; py++) {
            for (let px = minX; px <= maxX; px++) {
                let t = 0;
                if (lenSq > 0) {
                    t = ((px - x0) * dx + (py - y0) * dy) / lenSq;
                    if (t < 0) t = 0;
                    else if (t > 1) t = 1;
                }
                const projX = x0 + t * dx;
                const projY = y0 + t * dy;
                const dist = Math.hypot(px - projX, py - projY);
                if (dist <= half + 1) {
                    const cov = Math.max(0, Math.min(1, half + 0.5 - dist));
                    if (cov > 0) blendPixel(px, py, cr, cg, cb, cov * alpha);
                }
            }
        }
    };

    const drawCircleAA = (cx, cy, radius, hex, alpha = 1) => {
        const [cr, cg, cb] = hexToRgb(hex);
        const pad = Math.ceil(radius) + 2;
        const minX = Math.max(0, Math.floor(cx) - pad);
        const maxX = Math.min(width - 1, Math.ceil(cx) + pad);
        const minY = Math.max(0, Math.floor(cy) - pad);
        const maxY = Math.min(height - 1, Math.ceil(cy) + pad);
        for (let py = minY; py <= maxY; py++) {
            for (let px = minX; px <= maxX; px++) {
                const dist = Math.hypot(px - cx, py - cy);
                const cov = Math.max(0, Math.min(1, radius + 0.5 - dist));
                if (cov > 0) blendPixel(px, py, cr, cg, cb, cov * alpha);
            }
        }
    };

    const measureText = (text, scale = 2) => {
        if (!text) return 0;
        return text.length * (6 * scale) - scale;
    };

    const drawText = (text, x, y, hex, scale = 2, align = 'left', alpha = 1) => {
        const str = String(text).toUpperCase();
        const [cr, cg, cb] = hexToRgb(hex);
        const totalWidth = measureText(str, scale);
        let startX = Math.round(x);
        if (align === 'center') startX = Math.round(x - totalWidth / 2);
        else if (align === 'right') startX = Math.round(x - totalWidth);

        const startY = Math.round(y);
        for (let i = 0; i < str.length; i++) {
            const glyph = FONT_5X7[str[i]] || FONT_5X7[' '];
            const gx = startX + i * (6 * scale);
            for (let row = 0; row < 7; row++) {
                const bits = glyph[row];
                for (let col = 0; col < 5; col++) {
                    if (bits & (1 << (4 - col))) {
                        for (let sy = 0; sy < scale; sy++) {
                            for (let sx = 0; sx < scale; sx++) {
                                blendPixel(gx + col * scale + sx, startY + row * scale + sy, cr, cg, cb, alpha);
                            }
                        }
                    }
                }
            }
        }
    };

    return {
        data,
        blendPixel,
        fillRect,
        strokeRect,
        drawDashedHLine,
        drawDashedVLine,
        drawLineAA,
        drawCircleAA,
        measureText,
        drawText,
    };
}

/**
 * Chooses a clean human-friendly X-axis tick interval.
 */
function pickTickStep(maxVal) {
    const candidates = [5, 10, 20, 25, 40, 50, 100, 150, 200, 250, 300, 500];
    const targetTicks = 6;
    for (const step of candidates) {
        if (maxVal / step <= targetTicks) return step;
    }
    return 500;
}

/**
 * Renders a cumulative probability curve PNG buffer from a gacha simulation result.
 *
 * @param {Object} params
 * @param {Float32Array} params.cdf - Cumulative probability (0..100) indexed by pull count
 * @param {number} params.userPulls - User's total available pulls
 * @param {number} params.successRate - Exact success percentage at userPulls (0..100)
 * @param {string} params.targetLabel - E.g. "M0W1" or "C0R1 + C0R1"
 * @param {number} params.accentColor - Hex color (e.g. 0x2ECC71)
 * @param {{ p50: number, p75: number, p90: number, p99: number }} params.percentiles
 * @returns {Buffer} PNG image buffer
 */
function renderProbabilityChart({
    cdf,
    userPulls,
    successRate,
    targetLabel,
    accentColor = 0x2ECC71,
    percentiles,
}) {
    const width = 760;
    const height = 340;

    const plotLeft = 72;
    const plotRight = width - 36;
    const plotTop = 52;
    const plotBottom = height - 48;
    const plotW = plotRight - plotLeft;
    const plotH = plotBottom - plotTop;

    const canvas = createCanvas(width, height, 0x2B2D31);

    // Subtle outer border & dark plot surface
    canvas.strokeRect(0, 0, width, height, 0x3F4147, 1);
    canvas.fillRect(plotLeft, plotTop, plotW, plotH, 0x1E1F22, 1);

    // Determine clean X-axis upper bound (keep S-curve well-framed even if user budget is huge)
    const p99 = Math.max(10, percentiles.p99);
    const maxCurveX = Math.max(p99 * 1.08, cdf.length - 1);
    const desiredMaxX = userPulls <= p99 * 1.45
        ? Math.max(p99 * 1.08, userPulls * 1.08)
        : p99 * 1.15;
    const tickStep = pickTickStep(Math.max(10, desiredMaxX));
    const xMax = Math.max(tickStep, Math.ceil(desiredMaxX / tickStep) * tickStep);

    const toX = (pullsVal) => plotLeft + (Math.min(xMax, Math.max(0, pullsVal)) / xMax) * plotW;
    const toY = (pctVal) => plotBottom - (Math.min(100, Math.max(0, pctVal)) / 100) * plotH;

    // Horizontal gridlines + Y-axis labels
    const yTicks = [0, 25, 50, 75, 100];
    for (const pct of yTicks) {
        const y = toY(pct);
        if (pct > 0 && pct < 100) {
            const isMid = pct === 50 || pct === 75;
            canvas.drawDashedHLine(plotLeft + 1, plotRight - 1, y, isMid ? 0x4E5058 : 0x32343A, 1, isMid ? 6 : 3, 4);
        }
        canvas.drawText(`${pct}%`, plotLeft - 10, y - 7, 0xB5BAC1, 2, 'right');
    }

    // Subtle 90% reference line
    const y90 = toY(90);
    canvas.drawDashedHLine(plotLeft + 1, plotRight - 1, y90, 0x4E5058, 0.7, 4, 5);
    canvas.drawText('90%', plotRight - 6, y90 + 4, 0x80848E, 1, 'right');

    // Vertical gridlines + X-axis labels
    for (let xVal = 0; xVal <= xMax; xVal += tickStep) {
        const x = toX(xVal);
        if (xVal > 0 && xVal < xMax) {
            canvas.drawDashedVLine(x, plotTop + 1, plotBottom - 1, 0x2F3136, 1, 3, 5);
        }
        canvas.drawText(`${xVal}`, x, plotBottom + 10, 0xB5BAC1, 2, 'center');
    }

    // Helper to look up CDF value at any pull count
    const cdfAt = (pullCount) => {
        if (pullCount <= 0) return cdf[0] || 0;
        if (pullCount >= cdf.length) return 100;
        return cdf[pullCount];
    };

    // Shaded translucent area under the CDF curve (pixel column by column for smoothness)
    const [ar, ag, ab] = hexToRgb(accentColor);
    for (let px = plotLeft + 1; px < plotRight; px++) {
        const t = (px - plotLeft) / plotW;
        const pullsF = t * xMax;
        const pLo = Math.floor(pullsF);
        const pHi = Math.min(Math.ceil(maxCurveX), pLo + 1);
        const frac = pullsF - pLo;
        const prob = cdfAt(pLo) * (1 - frac) + cdfAt(pHi) * frac;
        const topY = Math.round(toY(prob));

        for (let py = topY; py < plotBottom; py++) {
            const depth = (py - topY) / Math.max(1, plotBottom - topY);
            const alpha = 0.30 * (1 - depth * 0.85);
            canvas.blendPixel(px, py, ar, ag, ab, alpha);
        }
    }

    // Draw smooth anti-aliased CDF curve
    const sampleStep = Math.max(1, Math.floor(xMax / 260));
    let prevX = toX(0);
    let prevY = toY(cdfAt(0));
    for (let p = sampleStep; p <= xMax; p += sampleStep) {
        const curX = toX(p);
        const curY = toY(cdfAt(p));
        canvas.drawLineAA(prevX, prevY, curX, curY, 2.8, accentColor, 1);
        prevX = curX;
        prevY = curY;
    }
    if (prevX < plotRight) {
        canvas.drawLineAA(prevX, prevY, plotRight, toY(cdfAt(xMax)), 2.8, accentColor, 1);
    }

    // Plot frame border (drawn after fill so edges stay crisp)
    canvas.strokeRect(plotLeft, plotTop, plotW, plotH, 0x4E5058, 1);

    // Marker for user's current pull budget
    const isClampedRight = userPulls > xMax;
    const markerX = isClampedRight ? plotRight - 2 : toX(userPulls);
    const markerY = toY(successRate);

    if (!isClampedRight) {
        canvas.drawDashedVLine(markerX, markerY, plotBottom - 1, 0xFFFFFF, 0.75, 5, 4);
    }
    canvas.drawCircleAA(markerX, markerY, 8.5, accentColor, 0.35);
    canvas.drawCircleAA(markerX, markerY, 5.5, 0xFFFFFF, 1);
    canvas.drawCircleAA(markerX, markerY, 3.2, accentColor, 1);

    // Callout pill for user's budget & probability
    const rateLabel = successRate >= 99.995
        ? '100%'
        : (successRate > 0 && successRate < 0.05 ? '<0.1%' : `${successRate.toFixed(1)}%`);
    const pillText = `${userPulls} PULLS (${rateLabel})`;
    const pillW = canvas.measureText(pillText, 2) + 20;
    const pillH = 26;

    // Smart placement: avoid clipping any border
    let pillX = markerX + 14;
    if (pillX + pillW > plotRight - 8) {
        pillX = markerX - pillW - 14;
    }
    pillX = Math.max(plotLeft + 8, Math.min(plotRight - pillW - 8, pillX));

    let pillY = markerY - pillH / 2;
    if (pillY < plotTop + 8) pillY = plotTop + 8;
    if (pillY + pillH > plotBottom - 8) pillY = plotBottom - pillH - 8;

    canvas.fillRect(pillX, pillY, pillW, pillH, 0x111214, 0.92);
    canvas.strokeRect(pillX, pillY, pillW, pillH, accentColor, 0.95);
    canvas.fillRect(pillX, pillY, 4, pillH, accentColor, 1);
    canvas.drawText(pillText, pillX + 11, pillY + 6, 0xF2F3F5, 2, 'left');

    // Title & subtitle
    canvas.drawText(`CUMULATIVE ODDS - ${targetLabel}`, plotLeft, 18, 0xF2F3F5, 2, 'left');
    canvas.drawText('PULLS NEEDED', plotLeft + plotW / 2, height - 16, 0x80848E, 1, 'center');

    return encodePng(width, height, canvas.data);
}

module.exports = {
    renderProbabilityChart,
};
