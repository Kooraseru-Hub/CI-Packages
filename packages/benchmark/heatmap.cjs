"use strict";

const palette = [[32, 100, 190], [89, 87, 134], [250, 145, 189]];

function color(value) {
    const scaled = Math.max(0, Math.min(2, value * 2));
    const stop = Math.min(1, Math.floor(scaled));
    const fraction = scaled - stop;
    return "rgb(" + palette[stop].map((channel, index) =>
        Math.round(channel + (palette[stop + 1][index] - channel) * fraction)).join(",") + ")";
}

function median(values) {
    if (!values.length || !values.every(value => Number.isFinite(value) && value >= 0)) throw Error("Invalid benchmark samples");
    values = [...values].sort((a, b) => a - b);
    const center = Math.floor(values.length / 2);
    return values.length % 2 ? values[center] : (values[center - 1] + values[center]) / 2;
}

function text(x, y, value, attributes = "") {
    return `<text x="${x}" y="${y}" ${attributes}>${String(value).replace(/[&<>"\']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","\'":"&apos;"}[c]))}</text>`;
}

function svg(body, dimensions = "0 0 800 800") {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${dimensions}"><g font-family="sans-serif" fill="white">${body}</g></svg>\n`;
}

module.exports = { color, median, text, svg };
