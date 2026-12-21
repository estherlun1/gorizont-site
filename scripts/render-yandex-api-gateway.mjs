import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const templatePath = resolve(here, "../deployment/yandex/api-gateway.openapi.template.yaml");
const template = await readFile(templatePath, "utf8");

const required = {
  __AUTH_FUNCTION_ID__: process.env.AUTH_FUNCTION_ID,
  __APP_API_FUNCTION_ID__: process.env.APP_API_FUNCTION_ID,
  __AUTH_RUNTIME_SERVICE_ACCOUNT_ID__: process.env.AUTH_RUNTIME_SERVICE_ACCOUNT_ID ?? "ajemq3g7s6634k97a231",
  __APP_API_RUNTIME_SERVICE_ACCOUNT_ID__: process.env.APP_API_RUNTIME_SERVICE_ACCOUNT_ID ?? "ajepu2gibl0v08v4kvjs",
  __API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID__: process.env.API_GATEWAY_INVOKER_SERVICE_ACCOUNT_ID,
};

for (const [placeholder, value] of Object.entries(required)) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{5,127}$/.test(value)) {
    throw new Error(`Missing or invalid environment variable for ${placeholder}.`);
  }
}

let rendered = template;
for (const [placeholder, value] of Object.entries(required)) {
  rendered = rendered.split(placeholder).join(value);
}

if (/__[A-Z0-9_]+__/.test(rendered)) {
  throw new Error("Unresolved deployment placeholders remain in the API Gateway specification.");
}

if (!rendered.includes('payload_format_version: "1.0"')) {
  throw new Error("Expected API Gateway payload format 1.0 to preserve the actual path and multi-value Set-Cookie headers.");
}

const outputPath = process.env.API_GATEWAY_OUTPUT_PATH;
if (outputPath) {
  await writeFile(resolve(outputPath), rendered, { mode: 0o600 });
  process.stdout.write("Rendered API Gateway OpenAPI specification.\n");
} else {
  process.stdout.write(rendered);
}
