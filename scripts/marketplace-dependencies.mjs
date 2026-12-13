import { getVercelOidcTokenSync } from "@vercel/oidc";
import { get, put } from "@vercel/blob";
import sharp from "sharp";

// The SDK defaults to multiple retries. Keep transfers bounded on the demo plan.
process.env.VERCEL_BLOB_RETRIES = "0";
export const dependencies = { sharp, get, put, getVercelOidcTokenSync };
