import groovy.json.JsonOutput
import groovy.json.JsonSlurper
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration

def origin = props.getProperty('origin')
def payload = Path.of(props.getProperty('payload'))
def stage = args[0]

def request = { String method, String url, HttpRequest.BodyPublisher body, Map headers, int expected, String operation ->
    def outgoing = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(45)).method(method, body)
    headers.each { name, values -> values.each { value -> outgoing.header(name, value) } }
    def response = props.get('mediaflow.http').send(outgoing.build(), HttpResponse.BodyHandlers.ofString())
    if (response.statusCode() != expected) {
        throw new IllegalStateException(operation + ' returned HTTP ' + response.statusCode())
    }
    response.body()
}

def post = { String path, Map input, Map headers, int expected ->
    def body = input == null ? HttpRequest.BodyPublishers.noBody() :
        HttpRequest.BodyPublishers.ofString(JsonOutput.toJson(input))
    def response = request('POST', origin + path, body, headers + ['Content-Type': ['application/json']], expected, path)
    new JsonSlurper().parseText(response)
}

def upload = {
    def authorization = [Authorization: ['Bearer ' + props.getProperty('mediaflow.token')]]
    def key = UUID.randomUUID().toString()
    def video = post('/api/v1/videos', [title: 'Benchmark upload'], authorization + ['Idempotency-Key': [key]], 201)
    def session = post('/api/v1/videos/' + video.videoId + '/uploads',
        [sizeBytes: Files.size(payload), mediaType: 'video/mp4'], authorization + ['Idempotency-Key': [key]], 201)
    if (props.getProperty('variant') == 'relay') {
        def url = origin + '/internal/benchmarks/uploads/' + session.uploadId + '/content'
        request('PUT', url, HttpRequest.BodyPublishers.ofFile(payload),
            authorization + ['Content-Type': ['video/mp4']], 204, 'relay PUT')
    } else {
        request('PUT', session.uploadUrl, HttpRequest.BodyPublishers.ofFile(payload),
            ['content-type': ['video/mp4']] + session.requiredHeaders, 200, 'direct PUT')
    }
    def completed = post('/api/v1/uploads/' + session.uploadId + '/complete', null, authorization, 200)
    if (completed.status != 'UPLOADED' || !completed.sourceVersion) {
        throw new IllegalStateException('The upload confirmation did not include a source version.')
    }
    def details = new JsonSlurper().parseText(request('GET', origin + '/api/v1/videos/' + video.videoId,
        HttpRequest.BodyPublishers.noBody(), authorization, 200, 'video details'))
    if (details.status != 'UPLOADED') {
        throw new IllegalStateException('The upload did not reach UPLOADED.')
    }
}

def snapshot = { String name ->
    def process = new ProcessBuilder('docker', 'exec', props.getProperty('apiContainer'), 'cat',
        '/proc/net/dev', '/sys/fs/cgroup/cpu.stat', '/sys/fs/cgroup/memory.current').redirectErrorStream(true).start()
    def output = process.inputStream.getText('UTF-8')
    if (process.waitFor() != 0) {
        throw new IllegalStateException('Could not read API container network and CPU counters.')
    }
    def network = output.readLines().find { it.trim().startsWith('eth0:') }.split(':')[1].trim().split(/\s+/)
    def cpu = output.readLines().find { it.startsWith('usage_usec ') }.split(/\s+/)[1]
    def counters = [timestampMs: System.currentTimeMillis(), rxBytes: network[0] as long,
                    txBytes: network[8] as long, cpuMicroseconds: cpu as long,
                    memoryBytes: output.readLines().last() as long]
    Files.writeString(Path.of(props.getProperty('output'), name + '.json'), JsonOutput.toJson(counters))
}

try {
    if (stage == 'prepare') {
        props.put('mediaflow.http', HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(10)).build())
        def login = post('/api/v1/auth/login',
            [username: 'creator', password: System.getenv('MEDIAFLOW_CREATOR_PASSWORD')], [:], 200)
        props.setProperty('mediaflow.token', login.accessToken as String)
        8.times { upload() }
        snapshot('before')
    } else if (stage == 'upload') {
        upload()
    } else if (stage == 'finish') {
        snapshot('after')
    }
    SampleResult.setResponseCodeOK()
    SampleResult.setResponseMessage('OK')
    SampleResult.setSuccessful(true)
} catch (Exception failure) {
    SampleResult.setResponseCode('500')
    SampleResult.setResponseMessage(failure instanceof IllegalStateException ? failure.message : failure.class.simpleName)
    SampleResult.setSuccessful(false)
}
