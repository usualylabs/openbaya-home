/** Filled in by scripts/package.mjs from hub/migrations. */
declare module "openbaya:migrations" {
  const migrations: { name: string; queries: string[] }[];
  export default migrations;
}
