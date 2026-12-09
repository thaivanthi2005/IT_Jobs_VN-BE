import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import multer from "multer";
import { createCloudinaryStorage } from "../helper/cloudinary-storage.helper.js";

test("Multer uploads image/PDF/Word streams and preserves controller file fields", async () => {
  const uploads = [];
  const removed = [];
  const sdk = { uploader: {
    upload_stream(options, done) {
      const chunks = [];
      return new Writable({
        write(chunk, encoding, next) { chunks.push(chunk); next(); },
        final(next) {
          const bytes = Buffer.concat(chunks);
          uploads.push({ options, content: bytes.toString() });
          done(null, { secure_url: "https://res.cloudinary.com/test/file", public_id: "itjobs/test", bytes: bytes.length, resource_type: "raw" });
          next();
        },
      });
    },
    destroy(id, options, done) { removed.push({ id, options }); done(null); },
  } };
  const storage = createCloudinaryStorage(sdk);
  const app = express();
  app.post("/upload", multer({ storage }).single("file"), (req, res) => res.json(req.file));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    for (const [name, type] of [["avatar.png", "image/png"], ["cv.pdf", "application/pdf"], ["cv.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]]) {
      const body = new FormData();
      body.set("file", new Blob([`content:${name}`], { type }), name);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/upload`, { method: "POST", body });
      assert.equal(response.status, 200);
      const file = await response.json();
      assert.equal(file.path, "https://res.cloudinary.com/test/file");
      assert.equal(file.filename, "itjobs/test");
      assert.equal(file.size, Buffer.byteLength(`content:${name}`));
      assert.equal(uploads.at(-1).content, `content:${name}`);
      assert.equal(uploads.at(-1).options.resource_type, "auto");
      assert.ok(uploads.at(-1).options.allowed_formats.includes("docx"));
    }
    await new Promise((resolve, reject) => storage._removeFile({}, { filename: "itjobs/test", resourceType: "raw" }, (err) => err ? reject(err) : resolve()));
    assert.deepEqual(removed[0], { id: "itjobs/test", options: { resource_type: "raw", invalidate: true } });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("upload stream failures reach Multer exactly once", async () => {
  const failure = new Error("simulated storage failure");
  const sdk = { uploader: { upload_stream(options, done) {
    return new Writable({ write(chunk, encoding, next) { done(failure); next(failure); } });
  } } };
  let callbacks = 0;
  await new Promise((resolve) => createCloudinaryStorage(sdk)._handleFile({}, { stream: Readable.from(["test"]) }, (error) => {
    callbacks += 1;
    assert.equal(error, failure);
    resolve();
  }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(callbacks, 1);
});
