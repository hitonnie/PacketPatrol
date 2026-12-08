# Packet Patrol

Packet Patrol is an office network troubleshooting game. Investigate outages and fix simulated network faults with Cisco IOS-style, Windows, and Linux commands.

- [Download the Windows installer v1.0.4](https://github.com/hitonnie/PacketPatrol/releases/download/v1.0.4/Packet-Patrol-Setup-1.0.4.exe)
- [Release and SHA-256 checksum](https://github.com/hitonnie/NetOps/releases/tag/v1.0.4)
- [Game source](https://github.com/hitonnie/PacketPatrol/tree/packet-patrol-source)
- [Report a bug](https://github.com/hitonnie/NetOps/issues)

To open the website locally, download or clone this repository and open `index.html`. Select Play in browser to start the game. Refreshing the browser game resets your progress.

## Video walkthroughs

Watch all 37 simulated incidents with original instrumental background music. The clips show the diagnosis, repair, and in-game verification, with English subtitles available in the MP4 files.

### 01. Access port administratively shut down

https://github.com/user-attachments/assets/fc8682fe-2117-4f9b-ac27-dbcbd68dafa0

### 02. Desk cable knocked loose

https://github.com/user-attachments/assets/0ef59350-7739-4b80-b5f4-f425d60ef7cc

### 03. Crushed patch cable (CRC errors, 100 Mb/s)

https://github.com/user-attachments/assets/a383bf1c-54a2-47d6-9804-47389a7180aa

### 04. Typo in access VLAN after a desk move

https://github.com/user-attachments/assets/1055e3c3-e37f-43ce-8073-55b844d4729c

### 05. VLAN pruned from the access-switch trunk

https://github.com/user-attachments/assets/e05de98a-ae72-4656-a1fb-0484937f23b1

### 06. Native VLAN mismatch on uplink trunk

https://github.com/user-attachments/assets/6a7200a5-5a8e-427d-92e0-9bfc5eb58e5d

### 07. VLAN deleted from access switch

https://github.com/user-attachments/assets/53f02301-65bd-487e-bdf3-97c0022fefae

### 08. Hard-coded speed/duplex on an access port

https://github.com/user-attachments/assets/b1e4d482-928d-40f4-9ea1-0c5b31c3c045

### 09. Failed fiber optic on access-switch uplink

https://github.com/user-attachments/assets/87306c82-baa1-42a7-ab7f-6c02adc0c42d

### 10. Port-security violation from an unauthorised desk switch

https://github.com/user-attachments/assets/48de334e-c7fe-4966-bd38-639558baf478

### 11. Wi-Fi DHCP scope exhausted

https://github.com/user-attachments/assets/acfb8f94-a036-419e-a5b7-77270862ebce

### 12. Wrong default-router in DHCP pool

https://github.com/user-attachments/assets/4c2fce69-0d9f-4260-994c-fbc75c1b3ebe

### 13. Wrong DNS server in DHCP pool

https://github.com/user-attachments/assets/20a33f32-1d5d-473d-8a8d-ee5fa850c2c6

### 14. User set a static IP with the wrong gateway

https://github.com/user-attachments/assets/a387e57c-f736-4a35-86e6-b20040ecc069

### 15. Static IP with an oversized subnet mask

https://github.com/user-attachments/assets/cf6f5780-8ab5-44ac-96db-0e37f716b43a

### 16. Duplicate IP: PC configured with the printer's address

https://github.com/user-attachments/assets/e4098df8-8f73-4dec-b42e-83af290ea650

### 17. DNS service crashed

https://github.com/user-attachments/assets/a51ade96-b218-468e-a49b-8f8af5e82abe

### 18. Stale DNS A record after a server migration

https://github.com/user-attachments/assets/559f6c82-d761-4e47-a405-12cbb6c24f66

### 19. File-sharing service stopped

https://github.com/user-attachments/assets/5ee1432d-2c5d-4079-99bf-b13d0bc6168e

### 20. GitLab server disk full

https://github.com/user-attachments/assets/89d276ed-8208-4aaa-8865-f2964dfcc3ba

### 21. Default route removed from the core

https://github.com/user-attachments/assets/1eb847d0-3af1-4e8b-9636-3a3b26611aa4

### 22. Firewall return route typo

https://github.com/user-attachments/assets/652c04e3-44fb-4f18-a4f6-3b081d90abdd

### 23. ACL change blocks ERP for Finance

https://github.com/user-attachments/assets/a28a474d-1744-4f41-ad91-ad708c1e6d96

### 24. NAT ACL excludes the Wi-Fi subnet

https://github.com/user-attachments/assets/da93e397-89fa-4d34-8fcf-db86f5f8be18

### 25. PoE budget exceeded on SW-OFFICE

https://github.com/user-attachments/assets/aa0626be-4e67-4c1c-9397-e16090239faa

### 26. Co-channel interference from a neighbour's AP

https://github.com/user-attachments/assets/d216b78a-9dfb-4986-8707-6e1189c6f6b4

### 27. Offsite backup saturating the Internet circuit

https://github.com/user-attachments/assets/249b8ec9-e550-4234-99bb-0003e09f8af5

### 28. ISP upstream outage

https://github.com/user-attachments/assets/99d98c9e-e7c0-4861-aa9f-7c02adc0c42d

### 29. Compromised endpoint beaconing to C2

https://github.com/user-attachments/assets/8e809c37-5afb-47f1-b3ac-d59cd0042270

### 30. Rogue DHCP server (consumer router)

https://github.com/user-attachments/assets/08e5350b-70dd-46f3-9503-821ea5f1e39d

### 31. Unknown device scanning the network

https://github.com/user-attachments/assets/cd616847-ea1d-43dc-b39b-05c02ecddf36

### 32. SYN flood against the customer portal

https://github.com/user-attachments/assets/517e9a9d-dc76-4264-be76-4366c48d5844

### 33. NAT/PAT: Outside interface lost its role

https://github.com/user-attachments/assets/c8fb1b03-6dc8-4352-9473-d44786f4aa19

### 34. ACL: Broad deny shadows the ERP rule

https://github.com/user-attachments/assets/35d539d2-6053-4d36-ab6e-89b319ffbf18

### 35. OSPF: Transit area mismatch

https://github.com/user-attachments/assets/320162c0-475f-4a02-91ff-c38956900358

### 36. EtherChannel: Both LACP ends are passive

https://github.com/user-attachments/assets/43e8a1b5-01a3-4ca8-a263-e809d84fb27d

### 37. Router-on-a-stick: Wrong subinterface VLAN tag

https://github.com/user-attachments/assets/d04e38ed-aaf2-4531-9e43-b4798f15c28c
