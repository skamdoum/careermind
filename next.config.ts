import { assertEnvironment } from "./lib/auth/environment";
import path from "path";

assertEnvironment(process.env);

const nextConfig = {
  turbopack: {
    root: path.join(__dirname),
  },
};

export default nextConfig;