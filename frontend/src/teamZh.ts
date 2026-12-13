let TEAM_ZH_MAP: Record<string, string> = {};

export function setTeamZhMap(map?: Record<string, string>) {
  if (map) {
    TEAM_ZH_MAP = { ...TEAM_ZH_MAP, ...map };
  }
}

export function zhTeam(name: string | null | undefined): string {
  if (!name) return '';
  return TEAM_ZH_MAP[name.trim()] || name.trim();
}
