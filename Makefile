.PHONY: build run test race fuzz smoke vectors web clean

build:
	go build -o bin/ ./cmd/...

web:
	cd web && npm install && npm run build

run: build
	./bin/node

test:
	go vet ./...
	go test ./...

race:
	go test -race ./chain ./node ./types ./crypto ./codec ./poker

fuzz:
	go test ./types -run xxx -fuzz FuzzPayload -fuzztime 20s
	go test ./types -run xxx -fuzz FuzzStoredBlock -fuzztime 20s

# Needs a running node (make run).
smoke: build
	./bin/smoke -url http://127.0.0.1:8545

vectors:
	go test ./types -run Vectors -update

clean:
	rm -rf bin
