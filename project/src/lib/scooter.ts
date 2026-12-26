export async function scooter(input: Record<string, unknown>, token?: string) {
  const response = await fetch('/.netlify/functions/scooter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(input),
    cache: 'no-store',
  });
  if (!response.ok) throw Error('Unable to process request');
  if (response.headers.get('content-type') === 'application/pdf') {
    const url = URL.createObjectURL(await response.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = 'TKAC-Scooter-Waiver.pdf';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return;
  }
  return response.json();
}
export function eastern(time: string) {
  return (
    new Date(time).toLocaleString('en-US', {
      timeZone: 'America/New_York',
      dateStyle: 'medium',
      timeStyle: 'short',
    }) + ' ET'
  );
}
