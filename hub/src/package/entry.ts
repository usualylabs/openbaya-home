// What openbaya.zip runs, installed from a phone with no command line or Git. The hub that
// npm run setup deploys starts at src/index.ts instead.
import migrations from "openbaya:migrations";
import { packaged } from "./app";

export default packaged(migrations);
