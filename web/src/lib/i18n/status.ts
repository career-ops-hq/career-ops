import { translateStatus as translateStatusCore } from "./status.mjs";

export const translateStatus = translateStatusCore as (
  t: (key: string) => string,
  status: string,
) => string;
