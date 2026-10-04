// Component views carry no execution or installation authority. The client
// chooses a supported renderer; requests use the authenticated resource API.
export type ComponentView = Readonly<{id: string; title: string; profile: string; resource: string}>
export type InstalledComponentView = ComponentView & Readonly<{owner: string; revision: string; available: boolean; reason?: string}>
