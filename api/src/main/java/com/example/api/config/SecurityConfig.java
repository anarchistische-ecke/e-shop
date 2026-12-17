package com.example.api.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.authorization.AuthorizationDecision;
import org.springframework.security.authorization.AuthorizationManager;
import org.springframework.security.authorization.AuthorizationManagers;
import org.springframework.security.authorization.AuthorityAuthorizationManager;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationConverter;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtDecoders;
import org.springframework.security.web.access.intercept.RequestAuthorizationContext;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.util.StringUtils;

@Configuration
@EnableWebSecurity
public class SecurityConfig {

    @Value("${app.security.trusted-resource-role-clients:}")
    private String trustedResourceRoleClients;

    @Value("${app.security.require-strong-auth-for-privileged:true}")
    private boolean requireStrongAuthForPrivileged;

    @Value("${app.observability.prometheus-token:}")
    private String prometheusToken;

    @Bean
    public JwtDecoder jwtDecoder(
            @Value("${spring.security.oauth2.resourceserver.jwt.issuer-uri:}") String issuer
    ) {
        if (!StringUtils.hasText(issuer)) {
            throw new IllegalStateException("Keycloak issuer-uri is required");
        }
        return JwtDecoders.fromIssuerLocation(issuer);
    }

    @Bean
    public JwtAuthenticationConverter jwtAuthenticationConverter() {
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setJwtGrantedAuthoritiesConverter(
                new KeycloakJwtAuthoritiesConverter(trustedResourceRoleClients)
        );
        return converter;
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        AuthorizationManager<RequestAuthorizationContext> adminAccess =
                privilegedAccess("ADMIN");
        AuthorizationManager<RequestAuthorizationContext> managerAccess =
                privilegedAccess("MANAGER");
        AuthorizationManager<RequestAuthorizationContext> previewAccess =
                AuthorizationManagers.anyOf(
                        privilegedAccess("ADMIN"),
                        privilegedAccess("MANAGER"),
                        privilegedAccess("PUBLISHER")
                );
        AuthorizationManager<RequestAuthorizationContext> prometheusAccess =
                (authentication, context) -> new AuthorizationDecision(hasPrometheusAccess(context));

        http.csrf().disable();
        // Allow CORS from configured origins (CORS config is handled separately)
        http.cors();
        http.sessionManagement().sessionCreationPolicy(SessionCreationPolicy.STATELESS);
        http.authorizeHttpRequests(auth -> auth
                // Health/diagnostics endpoints
                .requestMatchers("/health/**").permitAll()
                .requestMatchers("/actuator/health/**", "/actuator/info").permitAll()
                .requestMatchers("/actuator/prometheus").access(prometheusAccess)
                .requestMatchers("/internal/directus/**").permitAll()
                .requestMatchers(HttpMethod.POST, "/auth/magic-link").permitAll()
                .requestMatchers(HttpMethod.POST, "/marketing/subscriptions/**").permitAll()
                .requestMatchers(HttpMethod.POST, "/marketing/subscriptions").permitAll()
                .requestMatchers("/chat/**").permitAll()
                .requestMatchers(HttpMethod.GET, "/content/preview/session").permitAll()
                .requestMatchers(HttpMethod.GET, "/content/preview/media/{fileId}").permitAll()
                .requestMatchers(HttpMethod.HEAD, "/content/preview/media/{fileId}").permitAll()
                .requestMatchers(HttpMethod.GET, "/content/preview/**").access(previewAccess)
                .requestMatchers(HttpMethod.GET, "/content/**").permitAll()
                .requestMatchers(HttpMethod.GET, "/customers/me").hasRole("CUSTOMER")
                .requestMatchers(HttpMethod.PUT, "/customers/me").hasRole("CUSTOMER")
                .requestMatchers(HttpMethod.PUT, "/customers/me/subscription").hasRole("CUSTOMER")
                .requestMatchers(HttpMethod.GET, "/orders/me").hasRole("CUSTOMER")
                .requestMatchers(HttpMethod.GET, "/orders/me/*/rma-requests").hasRole("CUSTOMER")
                .requestMatchers(HttpMethod.POST, "/orders/me/*/rma-requests").hasRole("CUSTOMER")
                // Allow cart operations and checkout for guests
                .requestMatchers("/carts/**").permitAll()
                .requestMatchers(HttpMethod.POST, "/orders").permitAll()
                .requestMatchers(HttpMethod.POST, "/orders/checkout").permitAll()
                .requestMatchers(HttpMethod.GET, "/orders/public/**").permitAll()
                .requestMatchers(HttpMethod.POST, "/orders/public/**").permitAll()
                .requestMatchers(HttpMethod.GET, "/payments/public-config").permitAll()
                .requestMatchers(HttpMethod.PUT, "/orders/**").access(adminAccess)
                .requestMatchers(HttpMethod.POST, "/payments/yookassa/webhook").permitAll()
                .requestMatchers(HttpMethod.POST, "/payments/yookassa/refund").access(adminAccess)
                .requestMatchers(HttpMethod.POST, "/payments/yookassa/cancel").access(adminAccess)
                .requestMatchers(HttpMethod.GET, "/promotions/active").permitAll()
                // Allow anyone to view products, categories and brands via GET
                .requestMatchers(HttpMethod.GET, "/products/**", "/categories/**", "/brands/**", "/catalogue/**").permitAll()
                // Inventory adjustments require admin privileges
                .requestMatchers(HttpMethod.POST, "/inventory/**").access(adminAccess)
                .requestMatchers(HttpMethod.POST, "/orders/admin-link").access(adminAccess)
                .requestMatchers(HttpMethod.POST, "/orders/manager-link").access(managerAccess)
                .requestMatchers("/managers/**").access(managerAccess)
                // Require admin for creating, updating or deleting products, categories and brands
                .requestMatchers(HttpMethod.POST, "/products/**", "/categories/**", "/brands/**").access(adminAccess)
                .requestMatchers(HttpMethod.PUT, "/products/**", "/categories/**", "/brands/**").access(adminAccess)
                .requestMatchers(HttpMethod.DELETE, "/products/**", "/categories/**", "/brands/**").access(adminAccess)
                // Admin-only endpoints
                .requestMatchers("/admin/**").access(adminAccess)
                // Only admins can view orders, customers and shipments
                .requestMatchers(HttpMethod.GET, "/orders", "/orders/*", "/customers/**", "/shipments/**").access(adminAccess)
                // All other API calls require authentication
                .anyRequest().authenticated()
        );
        http.oauth2ResourceServer(oauth2 -> oauth2
                .jwt(jwt -> jwt.jwtAuthenticationConverter(jwtAuthenticationConverter()))
        );
        http.exceptionHandling().authenticationEntryPoint((req, res, ex) -> res.sendError(401, "Unauthorized"));
        return http.build();
    }

    private AuthorizationManager<RequestAuthorizationContext> privilegedAccess(String role) {
        if (!requireStrongAuthForPrivileged) {
            return AuthorityAuthorizationManager.hasRole(role);
        }
        return PrivilegedAccessAuthorization.roleWithStrongAuth(role);
    }

    private boolean hasPrometheusAccess(RequestAuthorizationContext context) {
        if (!StringUtils.hasText(prometheusToken)) {
            return true;
        }

        String providedToken = context.getRequest().getHeader("X-Prometheus-Token");
        return prometheusToken.equals(providedToken);
    }
}
