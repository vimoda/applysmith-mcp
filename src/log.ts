const CHARACTERS_THAT_COULD_FORGE_A_LOG_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const MAX_LOGGED_CHARACTERS = 300;

export const oneLine = (text: string) => text.replace(CHARACTERS_THAT_COULD_FORGE_A_LOG_LINE, ' ').slice(0, MAX_LOGGED_CHARACTERS);
