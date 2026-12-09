const { t } = require('./i18n.cjs');
const path = require('node:path');
const { pathKey } = require('./settings.cjs');

function bookmarkState(data) { return { favorites: [...data.favorites], labels: { ...(data.favoriteLabels || {}) } }; }
function editBookmarkState(data, input, edit) {
  if (edit?.type === 'restore') {
    const { favorites, labels } = edit;
    const invalid = () => new Error(t("복원할 북마크 정보가 올바르지 않습니다."));
    if (!Array.isArray(favorites) || !labels || typeof labels !== 'object' || Array.isArray(labels)) throw invalid();
    const keys = new Set();
    for (const folder of favorites) {
      if (typeof folder !== 'string' || !path.isAbsolute(folder) || /[\x00-\x1f]/.test(folder) || keys.has(pathKey(folder))) throw invalid();
      keys.add(pathKey(folder));
    }
    const favoriteLabels = {};
    for (const [key, value] of Object.entries(labels)) {
      if (!keys.has(key) || typeof value !== 'string' || !value.trim() || value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) throw invalid();
      favoriteLabels[key] = value.trim();
    }
    return { favorites: favorites.map(folder => path.normalize(folder)), favoriteLabels };
  }
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error(t("북마크를 선택해 주세요."));
  const favorites = [...data.favorites], labels = { ...(data.favoriteLabels || {}) };
  const index = favorites.findIndex(value => pathKey(value) === pathKey(input));
  if (index < 0) throw new Error(t("이미 삭제되었거나 변경된 북마크입니다."));
  if (!edit || typeof edit !== 'object') throw new Error(t("변경할 내용을 입력해 주세요."));
  const current = favorites[index], key = pathKey(current);
  if (edit.type === 'rename') {
    if (typeof edit.name !== 'string' || edit.name.length > 80 || /[\x00-\x1f\x7f]/.test(edit.name)) throw new Error(t("표시 이름은 줄바꿈 없이 80자 이내로 입력해 주세요."));
    if (edit.name.trim()) labels[key] = edit.name.trim(); else delete labels[key];
  } else if (edit.type === 'retarget') {
    if (typeof edit.target !== 'string' || !path.isAbsolute(edit.target)) throw new Error(t("전체 폴더 경로를 입력해 주세요."));
    const target = path.normalize(edit.target), targetKey = pathKey(target);
    if (favorites.some((value, i) => i !== index && pathKey(value) === targetKey)) throw new Error(t("이미 등록된 북마크 폴더입니다."));
    favorites[index] = target;
    const label = labels[key]; delete labels[key]; if (label) labels[targetKey] = label;
  } else if (edit.type === 'move') {
    const positions = { first: 0, left: Math.max(0, index - 1), right: Math.min(favorites.length - 1, index + 1), last: favorites.length - 1 };
    if (!Object.hasOwn(positions, edit.direction)) throw new Error(t("올바른 이동 방향을 선택해 주세요."));
    favorites.splice(index, 1); favorites.splice(positions[edit.direction], 0, current);
  } else if (edit.type === 'place') {
    if (typeof edit.target !== 'string' || typeof edit.after !== 'boolean') throw new Error(t("이동할 위치를 선택해 주세요."));
    if (!favorites.some(value => pathKey(value) === pathKey(edit.target))) throw new Error(t("이동할 북마크를 찾을 수 없습니다."));
    if (key !== pathKey(edit.target)) {
      favorites.splice(index, 1);
      const target = favorites.findIndex(value => pathKey(value) === pathKey(edit.target));
      favorites.splice(target + Number(edit.after), 0, current);
    }
  } else if (edit.type === 'remove') { favorites.splice(index, 1); delete labels[key]; }
  else throw new Error(t("지원하지 않는 북마크 작업입니다."));
  return { favorites, favoriteLabels: labels };
}
module.exports = { bookmarkState, editBookmarkState };
