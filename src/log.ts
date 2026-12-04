const LOG_FORGING_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const MAX_LOGGED_CHARACTERS = 300;

export const oneLine = (text: string) => text.replace(LOG_FORGING_CHARACTERS, ' ').slice(0, MAX_LOGGED_CHARACTERS);
