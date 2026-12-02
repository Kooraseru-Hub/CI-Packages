"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {color,median,text,svg}=require("./heatmap.cjs");
test("Registry palette and transparent canvas",()=>{
 assert.equal(color(0),"rgb(32,100,190)");
 assert.equal(color(.5),"rgb(89,87,134)");
 assert.equal(color(1),"rgb(250,145,189)");
 assert.match(svg(text(0,0,"<x>")),/font-family="sans-serif".*&lt;x&gt;/);
 const values=[3,1,2,4];assert.equal(median(values),2.5);assert.deepEqual(values,[3,1,2,4]);
 assert.throws(()=>median([]),/Invalid/);
});
