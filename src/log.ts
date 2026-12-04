/** Error text can carry client input: keep it on one short line so it cannot forge log entries. */
export const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').slice(0, 300);
