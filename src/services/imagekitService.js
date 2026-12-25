const crypto = require("crypto");

/**
 * The two things about ImageKit that need its private key, and so cannot be
 * done by the clients: signing an upload, and deleting a file. The picture
 * bytes never pass through this server — the clients send them straight to
 * ImageKit with the signature, and load them straight from its URL.
 */

/** A signature is good for this long. ImageKit allows an hour at most. */
const SIGNATURE_SECONDS = 10 * 60;

/**
 * `IMAGEKIT_FOLDER`, with "-test" added on the test database: test and real
 * pictures live apart, so test runs can't delete real ones.
 */
function folder() {
  const name = (process.env.IMAGEKIT_FOLDER || "TaskAtHand").replace(
    /^\/+|\/+$/g,
    "",
  );
  return process.env.USE_TEST_DB === "true" ? `/${name}-test` : `/${name}`;
}

function config() {
  const {
    IMAGEKIT_PUBLIC_KEY: publicKey,
    IMAGEKIT_PRIVATE_KEY: privateKey,
    IMAGEKIT_URL_ENDPOINT: urlEndpoint,
  } = process.env;
  if (!publicKey || !privateKey || !urlEndpoint) return null;
  return { publicKey, privateKey, urlEndpoint: urlEndpoint.replace(/\/+$/, "") };
}

/**
 * What a client needs to upload one picture, or null when ImageKit isn't set
 * up. Contains the public key only.
 */
function uploadAuth(now = Date.now()) {
  const settings = config();
  if (!settings) return null;
  const token = crypto.randomUUID();
  const expire = Math.floor(now / 1000) + SIGNATURE_SECONDS;
  return {
    token,
    expire,
    signature: crypto
      .createHmac("sha1", settings.privateKey)
      .update(token + expire)
      .digest("hex"),
    publicKey: settings.publicKey,
    urlEndpoint: settings.urlEndpoint,
    folder: folder(),
  };
}

/** Whether a URL is a picture in this environment's folder of our account. */
function isOurs(url) {
  const settings = config();
  return Boolean(settings) && url.startsWith(`${settings.urlEndpoint}${folder()}/`);
}

/**
 * Delete a picture's file. Never throws: the board must be able to let go of
 * a picture even when ImageKit is unreachable. Files outside this
 * environment's folder are left alone — a copy of the real database must not
 * be able to delete the real pictures.
 * @returns {Promise<boolean>} whether the file is gone
 */
async function deleteFile({ url, fileId }, fetchImpl = fetch) {
  if (!fileId || !isOurs(url)) return false;
  try {
    const { privateKey } = config();
    const res = await fetchImpl(
      `https://api.imagekit.io/v1/files/${encodeURIComponent(fileId)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Basic ${Buffer.from(`${privateKey}:`).toString("base64")}`,
        },
      },
    );
    if (res.ok || res.status === 404) return true;
    console.error(`[ImageKit] Delete answered ${res.status}`);
  } catch (error) {
    console.error("[ImageKit] Delete failed:", error.message);
  }
  return false;
}

module.exports = { uploadAuth, isOurs, deleteFile, folder, SIGNATURE_SECONDS };
