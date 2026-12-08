import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadBridgeConfig } from "./config.js";
import { createBridgeServer } from "./server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const config = loadBridgeConfig();
const useFake = process.env.ADS_USE_FAKE_ADAPTERS === "1";
const webDistDir = path.resolve(__dirname, "../../web/dist");

const runtime = createBridgeServer(config, {
  useFakeAdapters: useFake,
  webDistDir
});

runtime.server.listen(config.port, config.host, () => {
  const token = runtime.sessionManager.getBootstrapToken();
  console.log(`[AI Dev Story Bridge] listening on http://${config.host}:${config.port}`);
  console.log(`[Auth] 1회용 접속 URL: http://${config.host}:${config.port}/#token=${token}`);
  console.log(`[Auth] Dev Web UI URL: http://127.0.0.1:4173/#token=${token}`);
  if (useFake) {
    console.log(`[Mode] FakeAdapter 모드로 실행 중 (ADS_USE_FAKE_ADAPTERS=1)`);
  }
});

process.on("SIGINT", async () => {
  await runtime.close();
  process.exit(0);
});
