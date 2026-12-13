/**
 * Madaqish (مداقش) - Custom Character Avatars (17 Selectable Characters)
 */

export const AVATARS = [
  { id: 'av1', label: 'فيصل ابراهيم', src: 'assets/avatars/av1.jpg', fit: 'cover' },
  { id: 'av2', label: 'بيق سمايل', src: 'assets/avatars/av2.jpg', fit: 'cover' },
  { id: 'av5', label: 'حسون البارقي', src: 'assets/avatars/av5.jpg', fit: 'cover' },
  { id: 'av6', label: 'ايسكريم بديسمبر', src: 'assets/avatars/av6.jpg', fit: 'cover' },
  { id: 'av7', label: 'الاندلسي', src: 'assets/avatars/av7.jpg', fit: 'cover' },
  { id: 'av8', label: 'ابو مرسال', src: 'assets/avatars/av8.jpg', fit: 'cover' },
  { id: 'av13', label: 'الكلب', src: 'assets/avatars/av13.jpg', fit: 'cover', pos: 'center 72%' },
  { id: 'av14', label: 'جونان', src: 'assets/avatars/av14.jpg', fit: 'cover', pos: 'center 26%' },
  { id: 'av15', label: 'وجه النكبه', src: 'assets/avatars/av15.jpg', fit: 'cover', pos: 'center 46%' },
  { id: 'av16', label: 'ابوحيمد', src: 'assets/avatars/av16.jpg', fit: 'cover', pos: 'center 42%' },
  { id: 'av17', label: 'بوعلي', src: 'assets/avatars/av17.jpg', fit: 'cover', pos: 'center 62%' },
  { id: 'av18', label: 'ميشو', src: 'assets/avatars/av18.jpg', fit: 'cover', pos: 'center 22%' },
  { id: 'av3', label: 'الرياض', src: 'assets/avatars/av3.jpg', fit: 'cover' },
  { id: 'av4', label: 'الملك فهد', src: 'assets/avatars/av4.jpg', fit: 'cover' },
  { id: 'av9', label: 'جامعة سطام', src: 'assets/avatars/av9.png', fit: 'contain' },
  { id: 'av10', label: 'جامعة الإمام', src: 'assets/avatars/av10.png', fit: 'contain' },
  { id: 'av11', label: 'الملك سعود', src: 'assets/avatars/av11.png', fit: 'contain' },
  { id: 'av12', label: 'جامعة شقراء', src: 'assets/avatars/av12.png', fit: 'contain' }
].map(a => ({
  ...a,
  svg: `<img src="${a.src}" alt="${a.label}" class="avatar-img ${a.fit === 'contain' ? 'avatar-logo' : ''}"${a.pos ? ` style="object-position:${a.pos};"` : ''} />`
}));

export function getAvatarSvg(avatarId) {
  const found = AVATARS.find(a => a.id === avatarId) || AVATARS[0];
  return found.svg;
}

export function getAvatarByIndex(idx) {
  return AVATARS[idx % AVATARS.length];
}
