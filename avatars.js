/**
 * Madaqish (مداقش) - Custom Character Avatars (12 Uploaded Images)
 */

export const AVATARS = [
  { id: 'av1', label: 'راعي الشماغ', src: 'assets/avatars/av1.jpg', fit: 'cover' },
  { id: 'av2', label: 'الذيب', src: 'assets/avatars/av2.jpg', fit: 'cover' },
  { id: 'av3', label: 'الرياض', src: 'assets/avatars/av3.jpg', fit: 'cover' },
  { id: 'av4', label: 'الملك فهد', src: 'assets/avatars/av4.jpg', fit: 'cover' },
  { id: 'av5', label: 'الغترة البيضاء', src: 'assets/avatars/av5.jpg', fit: 'cover' },
  { id: 'av6', label: 'راعي النظارة', src: 'assets/avatars/av6.jpg', fit: 'cover' },
  { id: 'av7', label: 'راعي المايك', src: 'assets/avatars/av7.jpg', fit: 'cover' },
  { id: 'av8', label: 'راعي الوردة', src: 'assets/avatars/av8.jpg', fit: 'cover' },
  { id: 'av9', label: 'جامعة سطام', src: 'assets/avatars/av9.png', fit: 'contain' },
  { id: 'av10', label: 'جامعة الإمام', src: 'assets/avatars/av10.png', fit: 'contain' },
  { id: 'av11', label: 'الملك سعود', src: 'assets/avatars/av11.png', fit: 'contain' },
  { id: 'av12', label: 'جامعة شقراء', src: 'assets/avatars/av12.png', fit: 'contain' }
].map(a => ({
  ...a,
  svg: `<img src="${a.src}" alt="${a.label}" class="avatar-img ${a.fit === 'contain' ? 'avatar-logo' : ''}" />`
}));

export function getAvatarSvg(avatarId) {
  const found = AVATARS.find(a => a.id === avatarId) || AVATARS[0];
  return found.svg;
}

export function getAvatarByIndex(idx) {
  return AVATARS[idx % AVATARS.length];
}
