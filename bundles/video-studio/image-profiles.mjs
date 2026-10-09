// Creative presets belong to the composition. The connected resource owns the
// accepted schema, defaults, price, credential and execution/recovery policy.
export const profiles = [
  {id: 'sunburst_final', tool: 'image.sunburst', settings: {quality: 'max'}},
  {id: 'sunburst_draft', tool: 'image.sunburst', settings: {quality: 'high'}},
  {id: 'flare_final', tool: 'image.flare', settings: {quality: 'max'}},
  {id: 'flare_draft', tool: 'image.flare', settings: {quality: 'high'}},
].map(profile => ({...profile, settings: {aspect_ratio: '16:9', n: 1, ...profile.settings}}));

export function selectedProfile(id) {
  const profile = profiles.find(profile => profile.id === id);
  if (!profile) throw new Error('The image decision did not select a declared profile');
  return profile;
}
