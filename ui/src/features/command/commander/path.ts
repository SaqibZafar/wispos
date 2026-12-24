/** The commander belongs to no company, so its page also exists without one. */
export const commanderPath = (hasCompany: boolean) => hasCompany ? "/commander" : "/instance/commander";
