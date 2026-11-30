export const isTelegramVideo = (url) => /^https:\/\/t\.me\/c\/\d+\/\d+(?:[?#].*)?$/.test(url || '');
