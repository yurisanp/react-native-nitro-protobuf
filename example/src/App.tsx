import React, { useMemo, useState } from 'react'
import { SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { createMessageType, loadDescriptorBundle, protoFetch } from 'react-native-nitro-protobuf'
import { descriptorSetBase64 } from './gen/bundle'
import { Message, Status, User } from './gen/chat'

// Register the compiled schema once, at module load.
loadDescriptorBundle(descriptorSetBase64)

// To route requests through NitroFetch's native HTTP stack, wire it once at startup:
//   import { fetch } from 'react-native-nitro-fetch'
//   configureProtoFetch({ fetch })
// Without it, protoFetch falls back to the global fetch.

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
}

export default function App(): React.JSX.Element {
  // Strongly-typed codecs — binary work runs natively.
  const MessageType = useMemo(() => createMessageType<Message>('chat.Message', Message), [])
  const UserType = useMemo(() => createMessageType<User>('chat.User', User), [])
  const [log, setLog] = useState<string>('Tap "Run round-trip" to encode + decode natively.')

  const run = (): void => {
    const original: Message = {
      id: 'm-1',
      sender: { id: 'u-7', name: 'Ada', status: Status.ONLINE },
      text: 'Hello from Nitro 👋',
      attachments: [{ filename: 'note.txt', data: new Uint8Array([1, 2, 3, 4]) }],
      metadata: { source: 'example-app' },
      sequence: '9007199254740993', // int64 as string (proto3 JSON)
      sentAt: new Date(),
    }

    const bytes = MessageType.encode(original)
    const decoded = MessageType.decode(bytes)

    setLog(
      [
        `encoded ${bytes.byteLength} bytes:`,
        toHex(bytes),
        '',
        'decoded back:',
        JSON.stringify(MessageType.toJSON(decoded), null, 2),
      ].join('\n')
    )
  }

  // Fetch a protobuf User from an API and decode it natively (no protobuf.js).
  const fetchUser = async (): Promise<void> => {
    try {
      const user = await protoFetch('https://example.com/api/user', UserType, { timeoutMs: 5000 })
      setLog(`fetched User:\n${JSON.stringify(UserType.toJSON(user), null, 2)}`)
    } catch (err) {
      setLog(`fetch failed: ${String(err)}`)
    }
  }

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.title}>react-native-nitro-protobuf</Text>
      <TouchableOpacity style={styles.button} onPress={run}>
        <Text style={styles.buttonText}>Run round-trip</Text>
      </TouchableOpacity>
      <TouchableOpacity style={[styles.button, styles.buttonSpaced]} onPress={fetchUser}>
        <Text style={styles.buttonText}>Fetch protobuf User</Text>
      </TouchableOpacity>
      <ScrollView style={styles.logBox}>
        <View>
          <Text style={styles.log}>{log}</Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, backgroundColor: '#0b0f17' },
  title: { color: '#e6edf3', fontSize: 18, fontWeight: '700', marginBottom: 12 },
  button: { backgroundColor: '#2f81f7', borderRadius: 8, padding: 12, alignItems: 'center' },
  buttonSpaced: { marginTop: 8, backgroundColor: '#238636' },
  buttonText: { color: 'white', fontWeight: '600' },
  logBox: { marginTop: 16, flex: 1 },
  log: { color: '#9fb1c1', fontFamily: 'Courier', fontSize: 12 },
})
