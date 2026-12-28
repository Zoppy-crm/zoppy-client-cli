const CONTROLS_JSON_KEEPS = /[\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const JSON_NULL = 'null';

export function toTerminalJson(value: unknown, indent?: number): string {
    const text: string | undefined = JSON.stringify(value, null, indent);
    return (text ?? JSON_NULL).replace(CONTROLS_JSON_KEEPS, escapeControl);
}

function escapeControl(control: string): string {
    return `\\u${control.charCodeAt(0).toString(16).padStart(4, '0')}`;
}
