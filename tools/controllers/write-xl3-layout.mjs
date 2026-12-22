/** Writes the Launch Control XL 3 standalone layout the Bind tab offers for
 * download, from the same control table as the HEXATONE bindings. */
import { writeFile } from "node:fs/promises";
import { launchControlStandaloneLayout } from "../../src/shared/controllers/launch-control-xl.js";

const target = new URL("../../public/controllers/launch-control-xl-3/HEXATONE.syx", import.meta.url);
await writeFile(target, launchControlStandaloneLayout());
console.log("Wrote", target.pathname);
