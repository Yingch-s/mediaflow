export async function fileManifest(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return {
    mediaType: file.type,
    sizeBytes: file.size,
    sha256: btoa(String.fromCharCode(...new Uint8Array(digest))),
  }
}

export async function putSignedFile(grant, file) {
  const headers = new Headers()
  for (const [key, values] of Object.entries(grant.requiredHeaders)) {
    for (const value of values) headers.append(key, value)
  }
  return fetch(grant.uploadUrl, { method: 'PUT', headers, body: file })
}
