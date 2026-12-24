/** A suite organization alias: the key of the `organization` claim and of the suite's signed calls. Kept apart so login code does not pull in the connections. */
export const ORGANIZATION_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
